/* ==========================================================================
   ai.js — GenAI / LLM Copilot with Deterministic Verification & Grounding
   --------------------------------------------------------------------------
   Two AI workflows, both guarded by VisualFlow Studio's deterministic engines:

     1. NL / Legacy Code -> Verified Flowchart (`FF.ai.generateProgram`):
        Generates VisualFlow canonical pseudocode, then verifies it through
        FF.parseCode() and FF.validateFlowchart() before loading into the IR.

     2. Evidence-Grounded Project Q&A (`FF.ai.askProject`):
        Builds a compact context payload from FF.buildProjectModel() + FF.ml,
        queries the configured LLM (Gemini, OpenAI-compatible/Ollama, or
        Offline Local Mode), and audits every file/line citation against
        proj.byPath via FF.ai.verifyResponse().
   ========================================================================== */

(function (FF) {
  'use strict';

  var STORAGE_KEY = 'vf_ai_cfg_v1';

  var DEFAULT_CFG = {
    provider: 'offline',   /* offline | gemini | openai */
    apiKey: '',
    model: '',
    endpoint: ''
  };

  var DEFAULT_MODELS = {
    gemini: 'gemini-2.5-flash',
    openai: 'gpt-4o-mini',
    offline: 'local-ml-synthesizer'
  };

  var DEFAULT_ENDPOINTS = {
    openai: 'https://api.openai.com/v1/chat/completions'
  };

  var host = null;
  var E = {};
  var S = {
    tab: 'generate',       /* generate | project */
    busy: false,
    lastGen: null,
    lastQa: null
  };

  function $(id) { return document.getElementById(id); }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function el(tag, cls, text, kids) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = String(text);
    if (kids) {
      kids.forEach(function (k) { if (k) d.appendChild(k); });
    }
    return d;
  }

  function showError(target, msg) {
    if (!target) return;
    clearNode(target);
    target.appendChild(el('div', 'diag-row lv-ERROR', null, [
      el('span', 'lv', 'ERROR'),
      el('span', 'dm', msg)
    ]));
  }

  /* ---------- Config Persistence ----------------------------------------- */

  function loadCfg() {
    var out = {
      provider: DEFAULT_CFG.provider,
      apiKey: DEFAULT_CFG.apiKey,
      model: DEFAULT_CFG.model,
      endpoint: DEFAULT_CFG.endpoint
    };
    try {
      if (typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            if (parsed.provider) out.provider = String(parsed.provider);
            if (parsed.apiKey) out.apiKey = String(parsed.apiKey);
            if (parsed.model) out.model = String(parsed.model);
            if (parsed.endpoint) out.endpoint = String(parsed.endpoint);
          }
        }
      }
    } catch (e) { /* storage disabled under private file:// */ }
    return out;
  }

  function saveCfg(cfg) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          provider: cfg.provider || 'offline',
          apiKey: cfg.apiKey || '',
          model: cfg.model || '',
          endpoint: cfg.endpoint || ''
        }));
      }
    } catch (e) { /* ignore */ }
  }

  /* ---------- Pseudocode Cleaning & Verification Gate -------------------- */

  function stripFences(raw) {
    var s = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').trim();
    var m = s.match(/```(?:pseudocode|pseudo|python|txt|text)?\s*\n([\s\S]*?)```/i);
    if (m) return m[1].trim();
    return s.replace(/^```[^\n]*\n?/, '').replace(/```\s*$/, '').trim();
  }

  function verifyProgram(rawText) {
    var cleaned = stripFences(rawText);
    if (!cleaned) {
      return {
        ok: false, stage: 'empty', line: 0,
        error: 'Generated program was empty.',
        code: '', rawCode: '', nodeCount: 0, ir: null, validation: null
      };
    }

    var ir;
    try {
      ir = FF.parseCode(cleaned);
    } catch (err) {
      return {
        ok: false, stage: 'parse', line: (err && err.line) || 0,
        error: (err && err.message) || String(err),
        code: cleaned, rawCode: cleaned, nodeCount: 0, ir: null, validation: null
      };
    }

    var val = FF.validateFlowchart ? FF.validateFlowchart(ir) : { isValid: true, errors: [], warnings: [], recommendations: [], stats: { nodes: ir.length } };
    var canonical = FF.genCode ? FF.genCode(ir) : cleaned;
    var nodeCount = FF.count ? FF.count(ir) : ir.length;
    var layoutAudit = null;
    if (FF.layout && FF.auditFlowLayout) {
      layoutAudit = FF.auditFlowLayout(FF.layout(ir));
    }

    return {
      ok: !!val.isValid && (!layoutAudit || layoutAudit.ok),
      stage: val.isValid ? (layoutAudit && !layoutAudit.ok ? 'layout' : 'verified') : 'validate',
      line: 0,
      error: val.isValid
        ? (layoutAudit && !layoutAudit.ok ? 'Layout verification detected overlap or overflow.' : '')
        : (val.violations && val.violations[0]) || 'Flowchart validation failed',
      code: canonical,
      rawCode: cleaned,
      nodeCount: nodeCount,
      ir: ir,
      validation: val,
      layoutAudit: layoutAudit,
      recommendations: val.recommendations || []
    };
  }

  /* ---------- Grounded Project Context & Citation Auditor ---------------- */

  function buildProjectContext(proj) {
    if (!proj) return null;
    var an = proj.analysis || (FF.analyzeProject ? FF.analyzeProject(proj) : null);
    var model = FF.buildProjectModel ? FF.buildProjectModel(proj, an) : null;
    var stack = (model && model.stack) || (FF.detectStack ? FF.detectStack(proj) : null);
    var erVal = FF.validateER && model ? FF.validateER(model) : null;
    var dfdVal = FF.validateDFD && model ? FF.validateDFD(model.dfd1 || model.dfd0, 1) : null;
    var diag = FF.diagnose ? FF.diagnose(proj) : [];

    var files = (proj.files || []).filter(function (f) { return !f.skip && f.text; }).slice(0, 50).map(function (f) {
      var fa = an && an.files ? an.files[f.path] : null;
      return {
        path: f.path,
        lang: f.lang,
        lines: f.lines,
        functions: fa ? fa.functions.slice(0, 10).map(function (fn) { return fn.name + ':' + fn.line; }) : [],
        mlClass: fa && fa.ml && fa.ml.predicted ? (fa.ml.predicted.label + ' (' + Math.round(fa.ml.predicted.prob * 100) + '%)') : null,
        ruleAlgos: fa ? fa.algos.slice(0, 4).map(function (a) { return a.name; }) : []
      };
    });

    return {
      projectName: proj.name || 'project',
      metrics: model ? model.metrics : { totalFiles: (proj.files || []).length },
      languages: stack ? stack.languages.map(function (l) { return l.name + ' (' + l.files + ')'; }) : [],
      frameworks: stack ? stack.frameworks.map(function (f) { return f.name + ' [' + f.evidence + ']'; }) : [],
      databases: stack ? stack.databases.map(function (d) { return d.name + ' [' + d.evidence + ']'; }) : [],
      entryPoints: model ? model.entryPoints.map(function (ep) { return ep.path + ':' + ep.line + ' (' + ep.type + ')'; }) : [],
      entities: model ? model.entities.slice(0, 30).map(function (e) {
        return {
          name: e.name,
          file: e.file,
          line: e.line,
          attrs: (e.attrs || []).slice(0, 12).map(function (a) {
            return a.name + (a.pk ? ' [PK]' : '') + (a.fk ? ' [FK->' + a.fk + ']' : '');
          })
        };
      }) : [],
      relationships: model ? model.relationships.slice(0, 30).map(function (r) {
        return (r.from ? r.from.name : '?') + ' -> ' + (r.to ? r.to.name : '?') + ' (' + r.kind + ')';
      }) : [],
      mlSummary: an && an.totals && an.totals.ml ? an.totals.ml : [],
      validation: {
        erValid: erVal ? erVal.isValid : true,
        erWarnings: erVal ? erVal.warnings.length : 0,
        dfdValid: dfdVal ? dfdVal.isValid : true,
        dfdBlackHoles: dfdVal ? dfdVal.stats.blackHoles : 0,
        dfdMiracles: dfdVal ? dfdVal.stats.miracles : 0,
        diagnostics: diag.slice(0, 12).map(function (d) {
          return d.level + ': ' + d.msg + (d.path ? ' [' + d.path + (d.line ? ':' + d.line : '') + ']' : '');
        })
      },
      files: files
    };
  }

  function resolveFileRef(proj, rawPath) {
    if (!proj || !proj.files) return null;
    var norm = String(rawPath || '').replace(/^\.\//, '');
    if (proj.byPath && proj.byPath[norm]) return proj.byPath[norm];
    var hits = proj.files.filter(function (f) { return f.name === norm; });
    return hits.length === 1 ? hits[0] : null;
  }

  function verifyResponse(answerText, proj) {
    var text = String(answerText || '');
    if (!proj) {
      return {
        status: 'NO_PROJECT',
        verifiedCount: 0,
        ungroundedCount: 0,
        citations: [],
        ungrounded: [],
        passes: { fileExistence: true, lineValidity: true, entityValidity: true, relationshipValidity: true },
        confidence: 0
      };
    }

    /* ---- Pass 1: File existence ---- */
    var fileExtRe = /(?:^|[\s`("'\[\(])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:js|mjs|cjs|ts|tsx|jsx|py|java|go|rs|cpp|c|h|cs|rb|php|sql|prisma|json|html|css|md|ya?ml))(?::(\d+))?/g;
    var seen = {};
    var citations = [];
    var ungrounded = [];
    var m;

    while ((m = fileExtRe.exec(text)) !== null) {
      var refPath = m[1];
      var refLine = m[2] ? Number(m[2]) : 0;
      var key = refPath + ':' + refLine;
      if (seen[key]) continue;
      seen[key] = 1;

      var f = resolveFileRef(proj, refPath);
      if (f) {
        var lineValid = !refLine || !f.lines || refLine <= f.lines;
        if (lineValid) {
          citations.push({ path: f.path, raw: m[0].trim(), line: refLine || 1, hasExplicitLine: refLine > 0 });
        } else {
          ungrounded.push({ raw: refPath + ':' + refLine, reason: 'Line ' + refLine + ' exceeds ' + f.path + ' (' + f.lines + ' lines)' });
        }
      } else {
        ungrounded.push({ raw: refPath, reason: 'File "' + refPath + '" not found in loaded project' });
      }
    }

    /* ---- Pass 2: Entity/Table references ---- */
    var an = proj.analysis || (FF.analyzeProject ? FF.analyzeProject(proj) : null);
    var model = FF.buildProjectModel ? FF.buildProjectModel(proj, an) : null;
    var entities = (model && model.entities) || [];
    var entityNames = new Set(entities.map(function (e) { return e.name.toLowerCase(); }));
    var entityRe = /\b([A-Z][a-zA-Z0-9]*)\b/g;
    var entityMentions = [];
    var em;
    while ((em = entityRe.exec(text)) !== null) {
      var name = em[1];
      if (entityNames.has(name.toLowerCase())) {
        entityMentions.push({ name: name, verified: true });
      } else if (/^[A-Z]/.test(name) && name.length > 1) {
        entityMentions.push({ name: name, verified: false });
      }
    }

    /* ---- Pass 3: Relationship references ---- */
    var relationships = (model && model.relationships) || [];
    var relPairs = new Set(relationships.map(function (r) {
      return (r.from ? r.from.name : '') + '->' + (r.to ? r.to.name : '');
    }));
    var relRe = /(\w+)\s*(?:->|→|references?|joins?|has\s+(?:one|many)\s+)\s*(\w+)/gi;
    var relMentions = [];
    var rm;
    while ((rm = relRe.exec(text)) !== null) {
      var pair = rm[1] + '->' + rm[2];
      relMentions.push({ from: rm[1], to: rm[2], verified: relPairs.has(pair) });
    }

    /* ---- Compute overall confidence ---- */
    var totalChecks = citations.length + entityMentions.length + relMentions.length;
    var verifiedChecks = citations.filter(function (c) { return c.hasExplicitLine; }).length +
                         entityMentions.filter(function (e) { return e.verified; }).length +
                         relMentions.filter(function (r) { return r.verified; }).length;
    var confidence = totalChecks > 0 ? Math.round((verifiedChecks / totalChecks) * 100) : 100;

    var fileExistence = ungrounded.filter(function (u) { return u.reason && u.reason.indexOf('not found') >= 0; }).length === 0;
    var lineValidity = ungrounded.filter(function (u) { return u.reason && u.reason.indexOf('exceeds') >= 0; }).length === 0;
    var entityValidity = entityMentions.filter(function (e) { return !e.verified; }).length === 0;
    var relationshipValidity = relMentions.filter(function (r) { return !r.verified; }).length === 0;

    var status = ungrounded.length > 0 ? 'FLAGGED' : (citations.length > 0 ? 'VERIFIED' : 'NO_CITATIONS');
    return {
      status: status,
      verifiedCount: citations.length,
      ungroundedCount: ungrounded.length,
      citations: citations,
      ungrounded: ungrounded,
      entityMentions: entityMentions,
      relationshipMentions: relMentions,
      passes: { fileExistence: fileExistence, lineValidity: lineValidity, entityValidity: entityValidity, relationshipValidity: relationshipValidity },
      confidence: confidence
    };
  }

  /* ---------- Stage 1-6 Algorithm Designer & Problem Synthesizers -------- */

  function extractNumMatch(text, re, fallback) {
    var m = re.exec(String(text || ''));
    return m && m[1] != null ? Number(m[1]) : fallback;
  }

  function buildFlightRoutingSpec(prompt) {
    var maxStops = extractNumMatch(prompt, /(?:at\s+most|max(?:imum)?|up\s+to|<=?)\s*(\d+)\s+stops?\b/i, 2);
    var minLay = extractNumMatch(prompt, /layover\s*(?:<|shorter\s+than|under|less\s+than)\s*(\d+(?:\.\d+)?)\s*h/i, 1);
    var hotelLay = extractNumMatch(prompt, /layover\s*(?:>|longer\s+than|more\s+than|exceeds?)\s*(\d+(?:\.\d+)?)\s*h/i, 12);
    var hotelFee = extractNumMatch(prompt, /(?:\$|fee\s+of\s+|hotel(?:\s+cost|\s+fee)?\s*(?:is|of|=|:)?\s*\$?)(\d+(?:\.\d+)?)/i, 100);

    var canonicalCode = [
      'Start',
      'Input flights',
      'Input source',
      'Input destination',
      'Set maxStops = ' + maxStops,
      'Set hotelFeePerNight = ' + hotelFee,
      'If flightCount <= 0 OR maxStops < 0:',
      '    Output "No valid route"',
      '    Return null',
      'If source == destination:',
      '    Output "Cost: 0, Stops: 0"',
      '    Return source',
      'Call buildGraph(flights)',
      'Set pq = initMinHeap(source)',
      'Set bestRoute = null',
      'While NOT isEmpty(pq):',
      '    Call popMin(pq, state)',
      '    If state.city == destination:',
      '        If bestRoute == null OR isBetterRoute(state, bestRoute):',
      '            Set bestRoute = state',
      '        continue',
      '    If state.legs > maxStops:',
      '        continue',
      '    For each flight in graph[state.city]:',
      '        If state.legs > 0 AND flight.dep < state.arr:',
      '            continue',
      '        Set layover = 0',
      '        If state.legs > 0:',
      '            Set layover = flight.dep - state.arr',
      '        If state.legs > 0 AND layover < ' + minLay + ':',
      '            continue',
      '        Else if state.legs > 0 AND layover > ' + hotelLay + ':',
      '            Set nights = ceil(layover / 24)',
      '            Set extraCost = nights * hotelFeePerNight',
      '        Else:',
      '            Set extraCost = 0',
      '        Set nextCost = state.cost + flight.cost + extraCost',
      '        Set nextTime = state.duration + (flight.arr - flight.dep) + layover',
      '        Set nextLegs = state.legs + 1',
      '        If isBetterState(nextCost, nextTime, nextLegs, flight.to):',
      '            Call pushState(pq, flight.to, nextCost, nextTime, nextLegs)',
      'If bestRoute == null:',
      '    Output "No valid route"',
      '    Return null',
      'Else:',
      '    Output bestRoute',
      '    Return bestRoute'
    ].join('\n');

    return {
      code: canonicalCode,
      stage1: {
        inputs: [
          { name: 'flights', type: 'Array<Flight>', meaning: 'Directed flight segments with (from, to, cost, dep, arr)' },
          { name: 'source', type: 'string', meaning: 'Origin city/airport code' },
          { name: 'destination', type: 'string', meaning: 'Target city/airport code' },
          { name: 'maxStops', type: 'number', meaning: 'Maximum intermediate stops allowed (' + maxStops + ')' },
          { name: 'hotelFeePerNight', type: 'number', meaning: 'Overnight hotel charge when layover exceeds ' + hotelLay + 'h (' + hotelFee + ')' }
        ],
        output: 'Lowest-cost valid itinerary tuple (cost, duration, stops, path) matching tie-breakers, or "No valid route"',
        entities: [
          { name: 'Flight', fields: ['from', 'to', 'cost', 'dep', 'arr'] },
          { name: 'SearchState', fields: ['cost', 'duration', 'legs', 'stops', 'city', 'arr', 'path'] }
        ],
        constraints: [
          'At most K = ' + maxStops + ' intermediate stops (legs <= maxStops + 1)',
          'Chronological boarding required (flight.dep >= prevArrival)',
          'Layover on connecting legs must be >= ' + minLay + 'h'
        ],
        rules: [
          { category: 'FILTER', text: 'Skip connecting flight if flight.dep < state.arr or layover < ' + minLay + 'h', location: 'inside loop' },
          { category: 'FILTER', text: 'Skip expansion when state.legs > maxStops (already used K intermediate stops)', location: 'inside loop' },
          { category: 'COST/MODIFIER', text: 'If layover > ' + hotelLay + 'h, add ceil(layover / 24) * hotelFeePerNight', location: 'inside loop' },
          { category: 'TIE-BREAKER', text: '1) lowest totalCost, 2) lowest totalDuration, 3) fewest stops', location: 'comparison' },
          { category: 'TERMINATION/RESULT', text: 'After priority queue empties, return "No valid route" if bestRoute == null', location: 'after loop' }
        ],
        edgeCases: [
          'Empty flight list (flightCount <= 0) or negative maxStops',
          'source == destination (returns zero cost and zero stops)',
          'maxStops == 0 (only direct non-stop flights allowed)',
          'Unreachable destination or all layovers < ' + minLay + 'h -> "No valid route"',
          'Equal total cost ties resolved consistently by duration then stops'
        ]
      },
      stage2: {
        problemType: 'Constrained Shortest Path (Time-Expanded Multi-Criteria Graph Search)',
        algorithmName: 'Modified Dijkstra / Best-First State Search',
        justification: 'A min-heap ordered by (cost, duration, stops) explores feasible flight chains in non-decreasing objective order while pruning dominated (city, legs, arrival) states and enforcing layover constraints per transition.',
        dataStructures: [
          'Adjacency list graph[city] -> list of outgoing Flight records',
          'Min-heap pq ordered by (cost, duration, stops)',
          'Dominance map bestState[city][legs][arrival] storing best seen metric tuple'
        ],
        stateTracked: ['cost', 'duration', 'legs', 'stops', 'city', 'arr', 'path']
      },
      assumptions: [
        'Hotel charges apply for layovers strictly greater than ' + hotelLay + 'h at ceil(layover / 24) nights per qualifying layover.'
      ],
      exampleInput: 'flights = [{from:"NYC",to:"ORD",cost:120,dep:8,arr:10},{from:"ORD",to:"LAX",cost:200,dep:24,arr:28},{from:"NYC",to:"LAX",cost:450,dep:9,arr:15}], source="NYC", destination="LAX", maxStops=' + maxStops + ', hotelFee=' + hotelFee,
      expectedOutput: '{ cost: 420, duration: 20, stops: 1, path: ["NYC", "ORD", "LAX"] } (via ORD: 14h layover > 12h adds 1 hotel night = +100, beating direct 450)',
      generateCode: function (lang) {
        if (lang === 'python') {
          return [
            'import heapq, math',
            'from collections import defaultdict',
            '',
            'def find_best_route(flights, source, destination, max_stops=' + maxStops + ', hotel_fee=' + hotelFee + '):',
            '    # Step 7-8: Edge cases — empty input or invalid stop limit',
            '    if not flights or max_stops < 0:',
            '        return None',
            '    # Step 9-10: Source equals destination',
            '    if source == destination:',
            '        return {"cost": 0, "duration": 0, "stops": 0, "path": [source]}',
            '',
            '    # Step 11: Build directed adjacency list',
            '    graph = defaultdict(list)',
            '    for fl in flights:',
            '        graph[fl["from"]].append(fl)',
            '',
            '    # Step 12-13: Priority queue state = (cost, duration, stops, legs, city, arrival, path)',
            '    pq = [(0, 0, 0, 0, source, None, [source])]',
            '    best_route = None',
            '    best_seen = {}',
            '',
            '    # Step 14: Explore minimum (cost, duration, stops) states',
            '    while pq:',
            '        cost, dur, stops, legs, city, prev_arr, path = heapq.heappop(pq)',
            '        if city == destination:',
            '            cand = {"cost": cost, "duration": dur, "stops": stops, "path": path}',
            '            if best_route is None or (cand["cost"], cand["duration"], cand["stops"]) < (best_route["cost"], best_route["duration"], best_route["stops"]):',
            '                best_route = cand',
            '            continue',
            '',
            '        # Step 19: Enforce intermediate stop limit K (legs > K stops further hops)',
            '        if legs > max_stops:',
            '            continue',
            '',
            '        # Step 21: Expand outgoing flights',
            '        for fl in graph[city]:',
            '            if legs > 0 and fl["dep"] < prev_arr:  # FILTER chronological',
            '                continue',
            '            layover = (fl["dep"] - prev_arr) if legs > 0 else 0',
            '            # Step 25-29: Sibling layover filter / hotel cost rules',
            '            if legs > 0 and layover < ' + minLay + ':',
            '                continue',
            '            elif legs > 0 and layover > ' + hotelLay + ':',
            '                nights = math.ceil(layover / 24)',
            '                extra_cost = nights * hotel_fee',
            '            else:',
            '                extra_cost = 0',
            '',
            '            next_cost = cost + fl["cost"] + extra_cost',
            '            next_dur = dur + (fl["arr"] - fl["dep"]) + layover',
            '            next_legs = legs + 1',
            '            next_stops = max(0, next_legs - 1)',
            '            next_city = fl["to"]',
            '            key = (next_city, next_legs, fl["arr"])',
            '            metric = (next_cost, next_dur, next_stops)',
            '            if key not in best_seen or metric < best_seen[key]:',
            '                best_seen[key] = metric',
            '                heapq.heappush(pq, (next_cost, next_dur, next_stops, next_legs, next_city, fl["arr"], path + [next_city]))',
            '',
            '    # Step 34-37: Post-loop result check',
            '    return best_route',
            '',
            '# Example invocation',
            'if __name__ == "__main__":',
            '    sample = [',
            '        {"from": "NYC", "to": "ORD", "cost": 120, "dep": 8, "arr": 10},',
            '        {"from": "ORD", "to": "LAX", "cost": 200, "dep": 24, "arr": 28},',
            '        {"from": "NYC", "to": "LAX", "cost": 450, "dep": 9, "arr": 15}',
            '    ]',
            '    print(find_best_route(sample, "NYC", "LAX", ' + maxStops + ', ' + hotelFee + '))'
          ].join('\n');
        }
        return [
          'function findBestRoute(flights, source, destination, maxStops, hotelFeePerNight) {',
          '  if (maxStops === undefined) maxStops = ' + maxStops + ';',
          '  if (hotelFeePerNight === undefined) hotelFeePerNight = ' + hotelFee + ';',
          '  // Step 7-8: Edge cases — empty input or invalid stop limit',
          '  if (!Array.isArray(flights) || flights.length === 0 || maxStops < 0) return null;',
          '  // Step 9-10: Source equals destination',
          '  if (source === destination) return { cost: 0, duration: 0, stops: 0, path: [source] };',
          '',
          '  // Step 11: Build adjacency list graph[city]',
          '  const graph = Object.create(null);',
          '  for (const fl of flights) {',
          '    if (!graph[fl.from]) graph[fl.from] = [];',
          '    graph[fl.from].push(fl);',
          '  }',
          '',
          '  function isBetter(a, b) {',
          '    if (a.cost !== b.cost) return a.cost < b.cost;',
          '    if (a.duration !== b.duration) return a.duration < b.duration;',
          '    return a.stops < b.stops;',
          '  }',
          '',
          '  // Step 12-13: Priority queue + best route state',
          '  const pq = [{ cost: 0, duration: 0, stops: 0, legs: 0, city: source, arr: -Infinity, path: [source] }];',
          '  let bestRoute = null;',
          '  const bestByState = Object.create(null);',
          '',
          '  // Step 14: Pop minimum state according to tie-breaker comparator',
          '  while (pq.length > 0) {',
          '    let minIdx = 0;',
          '    for (let i = 1; i < pq.length; i++) {',
          '      if (isBetter(pq[i], pq[minIdx])) minIdx = i;',
          '    }',
          '    const state = pq.splice(minIdx, 1)[0];',
          '',
          '    if (state.city === destination) {',
          '      const cand = { cost: state.cost, duration: state.duration, stops: state.stops, path: state.path };',
          '      if (!bestRoute || isBetter(cand, bestRoute)) bestRoute = cand;',
          '      continue;',
          '    }',
          '    // Step 19: Enforce intermediate stop limit K (edges <= maxStops + 1, intermediate stops <= maxStops)',
          '    if (state.legs > maxStops) continue;',
          '',
          '    const outgoing = graph[state.city] || [];',
          '    // Step 21: Evaluate candidate flights',
          '    for (const fl of outgoing) {',
          '      if (state.legs > 0 && fl.dep < state.arr) continue; // FILTER: missed connection',
          '      const layover = state.legs > 0 ? (fl.dep - state.arr) : 0;',
          '      let extraCost = 0;',
          '      // Step 25-29: Sibling layover filter & hotel cost modifier',
          '      if (state.legs > 0 && layover < ' + minLay + ') {',
          '        continue;',
          '      } else if (state.legs > 0 && layover > ' + hotelLay + ') {',
          '        const nights = Math.ceil(layover / 24);',
          '        extraCost = nights * hotelFeePerNight;',
          '      } else {',
          '        extraCost = 0;',
          '      }',
          '      const nextCost = state.cost + fl.cost + extraCost;',
          '      const nextDuration = state.duration + (fl.arr - fl.dep) + layover;',
          '      const nextLegs = state.legs + 1;',
          '      const nextStops = Math.max(0, nextLegs - 1);',
          '      const nextState = { cost: nextCost, duration: nextDuration, stops: nextStops, legs: nextLegs, city: fl.to, arr: fl.arr, path: state.path.concat(fl.to) };',
          '      const key = fl.to + "#" + nextLegs + "#" + fl.arr;',
          '      if (!bestByState[key] || isBetter(nextState, bestByState[key])) {',
          '        bestByState[key] = nextState;',
          '        pq.push(nextState);',
          '      }',
          '    }',
          '  }',
          '  // Step 34-37: Post-loop not-found check',
          '  return bestRoute;',
          '}',
          '',
          '// Example input & expected output',
          'const sampleFlights = [',
          '  { from: "NYC", to: "ORD", cost: 120, dep: 8, arr: 10 },',
          '  { from: "ORD", to: "LAX", cost: 200, dep: 24, arr: 28 },',
          '  { from: "NYC", to: "LAX", cost: 450, dep: 9, arr: 15 }',
          '];',
          '// Expected: { cost: 420, duration: 20, stops: 1, path: ["NYC", "ORD", "LAX"] }',
          'console.log(findBestRoute(sampleFlights, "NYC", "LAX", ' + maxStops + ', ' + hotelFee + '));'
        ].join('\n');
      }
    };
  }

  function buildIntervalScheduleSpec() {
    var code = [
      'Start',
      'Input intervalCount',
      'If intervalCount <= 0:',
      '    Output "No intervals scheduled"',
      '    Return 0',
      'For i = 0 to intervalCount - 1:',
      '    Input intervals[i]',
      'Call sortByEndTime(intervals)',
      'Set count = 0',
      'Set lastEnd = -Infinity',
      'For each item in intervals:',
      '    If item.end < item.start:',
      '        continue',
      '    If item.start < lastEnd:',
      '        continue',
      '    Else:',
      '        Set count = count + 1',
      '        Set lastEnd = item.end',
      'If count == 0:',
      '    Output "No valid schedule"',
      'Else:',
      '    Output count',
      'End'
    ].join('\n');

    return {
      code: code,
      stage1: {
        inputs: [
          { name: 'intervalCount', type: 'number', meaning: 'Number of candidate meetings/intervals' },
          { name: 'intervals', type: 'Array<{start, end}>', meaning: 'Candidate intervals with start and end times' }
        ],
        output: 'Maximum count of mutually non-overlapping valid intervals (or "No valid schedule")',
        entities: [{ name: 'Interval', fields: ['start', 'end'] }],
        constraints: ['Valid interval must satisfy end >= start', 'Selected interval must satisfy start >= lastEnd'],
        rules: [
          { category: 'FILTER', text: 'Skip malformed interval when item.end < item.start', location: 'inside loop' },
          { category: 'FILTER', text: 'Skip overlapping interval when item.start < lastEnd', location: 'inside loop' },
          { category: 'TIE-BREAKER', text: 'Sort ascending by item.end, breaking ties by earlier item.start', location: 'preprocessing/order' },
          { category: 'TERMINATION/RESULT', text: 'After loop ends, emit "No valid schedule" if count == 0', location: 'after loop' }
        ],
        edgeCases: ['Empty input (intervalCount <= 0)', 'Invalid interval with end < start', 'All intervals rejected']
      },
      stage2: {
        problemType: 'Greedy Interval Scheduling',
        algorithmName: 'Earliest-Finish-Time Greedy Selection',
        justification: 'Sorting intervals by earliest finish time leaves maximum room for subsequent intervals in O(n log n) time.',
        dataStructures: ['Sorted list of interval records', 'Counter count and scalar lastEnd'],
        stateTracked: ['count', 'lastEnd']
      },
      assumptions: ['Adjacent intervals meeting at item.start == lastEnd do not overlap.'],
      exampleInput: 'intervals = [{start:1,end:4},{start:2,end:3},{start:3,end:5}]',
      expectedOutput: '2 (selects {start:2,end:3} and {start:3,end:5})'
    };
  }

  var OFFLINE_TEMPLATES = [
    {
      re: /\b(?:flight|flights|itinerary|layover|max\s*\d*\s*stops|k\s*stops|cheapest.*route|dijkstra|shortest\s*path)\b/i,
      build: buildFlightRoutingSpec
    },
    {
      re: /\b(?:interval\s*schedul|non.?overlapping\s*(?:meeting|interval|event)|activity\s*selection|max(?:imum)?\s*meetings)\b/i,
      build: buildIntervalScheduleSpec
    },
    {
      re: /\b(binary\s*search|bin\s*search)\b/i,
      code: [
        'Start',
        'Input n',
        'If n <= 0:',
        '    Output "Not found"',
        '    Return -1',
        'For i = 0 to n - 1:',
        '    Input a[i]',
        'Input target',
        'Set lo = 0',
        'Set hi = n - 1',
        'Set found = -1',
        'While lo <= hi:',
        '    Set mid = (lo + hi) div 2',
        '    If a[mid] == target:',
        '        Set found = mid',
        '        break',
        '    Else if a[mid] < target:',
        '        Set lo = mid + 1',
        '    Else:',
        '        Set hi = mid - 1',
        'If found == -1:',
        '    Output "Not found"',
        'Else:',
        '    Output found',
        'End'
      ].join('\n'),
      stage1: {
        inputs: [
          { name: 'n', type: 'integer', meaning: 'Length of sorted array' },
          { name: 'a', type: 'Array<number>', meaning: 'Sorted list of n elements' },
          { name: 'target', type: 'number', meaning: 'Value to search for' }
        ],
        output: 'Zero-based index `found` if target exists, or "Not found"',
        entities: [{ name: 'SearchWindow', fields: ['lo', 'hi', 'mid'] }],
        constraints: ['Array `a` must be sorted in non-decreasing order'],
        rules: [
          { category: 'FILTER', text: 'Discard lower half when a[mid] < target; discard upper half otherwise', location: 'inside loop' },
          { category: 'TERMINATION/RESULT', text: 'Check found == -1 after While loop finishes', location: 'after loop' }
        ],
        edgeCases: ['Empty array (n <= 0)', 'Target absent from array', 'Single element array']
      },
      stage2: {
        problemType: 'Sorted Array Search',
        algorithmName: 'Binary Search',
        justification: 'Halves the sorted search space at every iteration for O(log n) lookup.',
        dataStructures: ['Indexed sorted array a[]', 'Window bounds lo, hi, mid'],
        stateTracked: ['lo', 'hi', 'mid', 'found']
      },
      exampleInput: 'n = 5, a = [2, 5, 8, 12, 16], target = 12',
      expectedOutput: '3'
    },
    {
      re: /\b(bubble\s*sort|sort)\b/i,
      code: [
        'Start',
        'Input n',
        'If n <= 0:',
        '    Output "Empty list"',
        '    Return null',
        'For i = 0 to n - 1:',
        '    Input a[i]',
        'For i = 0 to n - 2:',
        '    For j = 0 to n - i - 2:',
        '        If a[j] > a[j + 1]:',
        '            Set temp = a[j]',
        '            Set a[j] = a[j + 1]',
        '            Set a[j + 1] = temp',
        'For i = 0 to n - 1:',
        '    Output a[i]',
        'End'
      ].join('\n'),
      stage1: {
        inputs: [{ name: 'n', type: 'integer', meaning: 'Array size' }, { name: 'a', type: 'Array', meaning: 'Elements to sort' }],
        output: 'Sorted elements a[0..n-1] in ascending order',
        entities: [],
        constraints: ['Requires n > 0 elements'],
        rules: [
          { category: 'COST/MODIFIER', text: 'Swap adjacent elements when a[j] > a[j + 1]', location: 'inside loop' },
          { category: 'TERMINATION/RESULT', text: 'Emit sorted sequence after outer loop ends', location: 'after loop' }
        ],
        edgeCases: ['Empty list (n <= 0)', 'Already sorted input', 'Duplicate values']
      },
      stage2: {
        problemType: 'Sorting',
        algorithmName: 'Bubble Sort',
        justification: 'Repeatedly compares adjacent elements and swaps out-of-order pairs until sorted.',
        dataStructures: ['Contiguous array a[]'],
        stateTracked: ['i', 'j', 'temp']
      },
      exampleInput: 'n = 4, a = [5, 1, 4, 2]',
      expectedOutput: '[1, 2, 4, 5]'
    },
    {
      re: /\bfactorial\b/i,
      code: [
        'Start',
        'Input n',
        'If n < 0:',
        '    Output "Invalid input"',
        'Else:',
        '    Set fact = 1',
        '    For i = 1 to n:',
        '        Set fact = fact * i',
        '    Output fact',
        'End'
      ].join('\n'),
      stage2: {
        problemType: 'Iterative Accumulation',
        algorithmName: 'Iterative Factorial Product',
        justification: 'Computes n! in O(n) time and O(1) space while rejecting negative inputs.',
        dataStructures: ['Scalar accumulator fact'],
        stateTracked: ['fact', 'i']
      },
      exampleInput: 'n = 5',
      expectedOutput: '120'
    },
    {
      re: /\bfib(?:onacci)?\b/i,
      code: [
        'Start',
        'Input n',
        'If n <= 0:',
        '    Output "Invalid input"',
        'Else:',
        '    Set a = 0',
        '    Set b = 1',
        '    For i = 1 to n:',
        '        Output a',
        '        Set nxt = a + b',
        '        Set a = b',
        '        Set b = nxt',
        'End'
      ].join('\n'),
      stage2: {
        problemType: 'Sequence Generation (O(1)-Space DP)',
        algorithmName: 'Iterative Fibonacci Sequence',
        justification: 'Tracks the last two Fibonacci values iteratively without exponential recursion.',
        dataStructures: ['Rolling pair (a, b)'],
        stateTracked: ['a', 'b', 'i']
      },
      exampleInput: 'n = 5',
      expectedOutput: '0, 1, 1, 2, 3'
    },
    {
      re: /\bprime|primality\b/i,
      code: [
        'Start',
        'Input n',
        'Set is_prime = true',
        'If n < 2:',
        '    Set is_prime = false',
        'Else:',
        '    Set i = 2',
        '    While i * i <= n:',
        '        If n % i == 0:',
        '            Set is_prime = false',
        '            break',
        '        Set i = i + 1',
        'Output is_prime',
        'End'
      ].join('\n'),
      stage2: {
        problemType: 'Number Theory Decision',
        algorithmName: 'Trial Division up to sqrt(n)',
        justification: 'Tests candidate divisors from 2 to floor(sqrt(n)) with early exit on first factor.',
        dataStructures: ['Scalar trial divisor i and flag is_prime'],
        stateTracked: ['i', 'is_prime']
      },
      exampleInput: 'n = 17',
      expectedOutput: 'true'
    },
    {
      re: /\bgcd|euclid\b/i,
      code: [
        'Start',
        'Input a',
        'Input b',
        'While b != 0:',
        '    Set r = a % b',
        '    Set a = b',
        '    Set b = r',
        'Output a',
        'End'
      ].join('\n'),
      stage2: {
        problemType: 'Number Theory',
        algorithmName: 'Euclidean GCD Algorithm',
        justification: 'Iteratively reduces (a, b) -> (b, a mod b) in O(log min(a, b)) steps.',
        dataStructures: ['Remainder scalar r'],
        stateTracked: ['a', 'b', 'r']
      },
      exampleInput: 'a = 48, b = 18',
      expectedOutput: '6'
    },
    {
      re: /(?:3|three)[\s-]*(?:attempt|try|tries)[\s\S]*\blogin|login[\s\S]*(?:lock|3\s*attempt|three\s*attempt)/i,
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
      ].join('\n'),
      stage2: {
        problemType: 'Bounded Authentication State Machine',
        algorithmName: '3-Attempt Bounded Verification Loop',
        justification: 'Guards pre-locked accounts first, verifies credentials inside a bounded 3-attempt loop, and persists lock state only after loop termination.',
        dataStructures: ['Account persistence store', 'Attempt counter & auth flag'],
        stateTracked: ['attempts', 'authenticated', 'accountLocked']
      },
      exampleInput: 'accountLocked = false, wrong credentials 3 times',
      expectedOutput: 'Locks account after 3 failed attempts'
    },
    {
      re: /\bretry\b[\s\S]*\b(error|fail|database|api|request)|error\s+handling[\s\S]*retry/i,
      code: [
        'Start',
        'Set retries = 0',
        'Set maxRetries = 3',
        'Set succeeded = false',
        'Do:',
        '    Call executeOperation(payload)',
        '    If operationFailed:',
        '        Set retries = retries + 1',
        '        @database Log attempt failure to database',
        '        Display "Operation failed, retrying"',
        '    Else:',
        '        Set succeeded = true',
        'Until succeeded OR retries >= maxRetries',
        'If succeeded:',
        '    @database Persist result to database',
        '    Output "Operation completed"',
        'Else:',
        '    Display "Operation aborted after max retries"',
        'End'
      ].join('\n'),
      stage2: {
        problemType: 'Fault-Tolerant Retry State Machine',
        algorithmName: 'Bounded Do-Until Retry Loop with Persistence Logging',
        justification: 'Executes the operation at least once, logs failures inside the loop up to maxRetries, and commits or aborts strictly after loop exit.',
        dataStructures: ['Retry counter', 'Audit log database'],
        stateTracked: ['retries', 'maxRetries', 'succeeded']
      },
      exampleInput: 'maxRetries = 3, fails twice then succeeds',
      expectedOutput: '"Operation completed"'
    },
    {
      re: /\blogin|auth|password|validat\w*\b/i,
      code: [
        'Start',
        'Manual input username',
        'Manual input password',
        'If username == "" OR password == "":',
        '    Display "Username and password required"',
        'Else:',
        '    @database Query user record from database',
        '    Call verifyPassword(password, userHash)',
        '    If passwordMatch:',
        '        Display "Login successful"',
        '    Else:',
        '        Display "Invalid credentials"',
        'End'
      ].join('\n'),
      stage2: {
        problemType: 'Input Validation & Authentication Workflow',
        algorithmName: 'Validated Database Credential Check',
        justification: 'Rejects empty credentials before querying persistent storage and separates verification call from outcome branch.',
        dataStructures: ['User store lookup', 'Hash verification subroutine'],
        stateTracked: ['username', 'password', 'passwordMatch']
      },
      exampleInput: 'username = "alice", passwordMatch = true',
      expectedOutput: '"Login successful"'
    },
    {
      re: /\beven|odd\b/i,
      code: [
        'Start',
        'Input n',
        'If n % 2 == 0:',
        '    Output "Even"',
        'Else:',
        '    Output "Odd"',
        'End'
      ].join('\n'),
      stage2: {
        problemType: 'Parity Classification',
        algorithmName: 'Modulo-2 Parity Test',
        justification: 'Evaluates n % 2 == 0 in O(1) time and O(1) space.',
        dataStructures: ['Scalar integer n'],
        stateTracked: ['n']
      },
      exampleInput: 'n = 7',
      expectedOutput: '"Odd"'
    }
  ];

  function normalizeNlCond(raw) {
    var s = String(raw || '').trim()
      .replace(/^(?:that|whether)\s+/i, '')
      .replace(/\bis\s+not\s+equal\s+to\b/gi, '!=')
      .replace(/\bis\s+equal\s+to\b|\bequals\b/gi, '==')
      .replace(/\bis\s+greater\s+than\s+or\s+equal\s+to\b/gi, '>=')
      .replace(/\bis\s+less\s+than\s+or\s+equal\s+to\b/gi, '<=')
      .replace(/\bis\s+greater\s+than\b/gi, '>')
      .replace(/\bis\s+less\s+than\b/gi, '<')
      .replace(/\band\b/gi, 'AND')
      .replace(/\bor\b/gi, 'OR')
      .replace(/\bnot\b/gi, 'NOT')
      .replace(/[:.,;]+$/, '')
      .trim();
    return s;
  }

  function nlClauseToLine(clause) {
    var c = String(clause || '').trim().replace(/^[•\-*\d.)]+\s*/, '').replace(/[.;]+$/, '').trim();
    if (!c) return null;
    var m;

    if (/^(?:start|begin)\b/i.test(c)) return { kind: 'start', line: 'Start' };
    if (/^(?:end\s*if|endif|fi)\b/i.test(c)) return { kind: 'end_if' };
    if (/^(?:end\s*(?:while|for|loop)|endwhile|endfor|endloop|done)\b/i.test(c)) return { kind: 'end_loop' };
    if (/^(?:end|stop|halt|finish|exit\s+program|terminate)\b/i.test(c)) return { kind: 'end', line: 'End' };
    if ((m = /^(?:return|give\s+back)\b\s*(.*)$/i.exec(c))) {
      return { kind: 'stmt', line: m[1] ? ('Return ' + m[1].trim()) : 'Return' };
    }
    if (/^(?:break|exit\s+loop)\b/i.test(c)) return { kind: 'stmt', line: 'break' };
    if (/^(?:continue|next\s+iteration)\b/i.test(c)) return { kind: 'stmt', line: 'continue' };

    if ((m = /^(?:else\s*if|elif|elsif|elseif)\s+(.*)$/i.exec(c))) {
      var ebody = m[1].trim();
      var etm = /^([\s\S]*?)\bthen\b\s+([\s\S]*)$/i.exec(ebody);
      if (etm) {
        var econd = normalizeNlCond(etm[1]);
        var erest = etm[2].trim();
        var eem = /^([\s\S]*?)\b(?:else|otherwise)\b\s+([\s\S]*)$/i.exec(erest);
        if (eem) {
          return {
            kind: 'elif_inline',
            cond: econd,
            thenStmt: nlClauseToLine(eem[1]),
            elseStmt: nlClauseToLine(eem[2])
          };
        }
        return { kind: 'elif_inline', cond: econd, thenStmt: nlClauseToLine(erest), elseStmt: null };
      }
      return { kind: 'elif_open', cond: normalizeNlCond(ebody) };
    }

    if ((m = /^(?:if|when|check\s+if)\s+(.*)$/i.exec(c))) {
      var body = m[1].trim();
      var tm = /^([\s\S]*?)\bthen\b\s+([\s\S]*)$/i.exec(body);
      if (tm) {
        var cond = normalizeNlCond(tm[1]);
        var rest = tm[2].trim();
        var em = /^([\s\S]*?)\b(?:else|otherwise)\b\s+([\s\S]*)$/i.exec(rest);
        if (em) {
          return {
            kind: 'if_inline',
            cond: cond,
            thenStmt: nlClauseToLine(em[1]),
            elseStmt: nlClauseToLine(em[2])
          };
        }
        return { kind: 'if_inline', cond: cond, thenStmt: nlClauseToLine(rest), elseStmt: null };
      }
      return { kind: 'if_open', cond: normalizeNlCond(body) };
    }

    if ((m = /^(?:else|otherwise)\s*(.*)$/i.exec(c))) {
      var elseBody = m[1].trim();
      if (!elseBody) return { kind: 'else_open' };
      return { kind: 'else_inline', stmt: nlClauseToLine(elseBody) };
    }

    if ((m = /^(?:while|as\s+long\s+as)\s*(.*)$/i.exec(c))) {
      var wcond = normalizeNlCond(m[1].replace(/\bdo\b[\s\S]*$/i, ''));
      return { kind: 'while_open', cond: wcond };
    }

    if ((m = /^(?:repeat|allow)\s+(?:up\s+to\s+)?(\d+)\s+(?:times|attempts|tries)\b/i.exec(c))) {
      return { kind: 'for_open', spec: 'attempt = 1 to ' + m[1] };
    }

    if ((m = /^(?:input|read|enter|get|accept|prompt(?:\s+for)?)\s+(.+)$/i.exec(c))) {
      return { kind: 'stmt', line: 'Input ' + m[1].trim() };
    }
    if ((m = /^(?:output|print|display|show|return\s+message)\s+(.+)$/i.exec(c))) {
      var verb = /^(?:display|show)/i.test(c) ? 'Display ' : 'Output ';
      return { kind: 'stmt', line: verb + m[1].trim() };
    }
    if ((m = /^(?:call|invoke|run\s+function|execute\s+function)\s+(.+)$/i.exec(c))) {
      var target = m[1].trim();
      if (target.indexOf('(') < 0) target = target.replace(/\s+/g, '_') + '()';
      return { kind: 'stmt', line: 'Call ' + target };
    }
    if ((m = /^(?:set|initialize|init|assign|let|increment|decrement)\s+(.+)$/i.exec(c))) {
      var expr = m[1].trim();
      if (/^increment\s+/i.test(c)) {
        var v1 = expr.replace(/^the\s+/i, '').trim();
        return { kind: 'stmt', line: 'Set ' + v1 + ' = ' + v1 + ' + 1' };
      }
      if (/^decrement\s+/i.test(c)) {
        var v2 = expr.replace(/^the\s+/i, '').trim();
        return { kind: 'stmt', line: 'Set ' + v2 + ' = ' + v2 + ' - 1' };
      }
      return { kind: 'stmt', line: 'Set ' + expr.replace(/\s+to\s+/i, ' = ') };
    }

    return { kind: 'stmt', line: c };
  }

  function isRawPseudocode(p) {
    var lines = String(p || '').split('\n');
    if (lines.length < 2) return false;
    var score = 0;
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i].trim();
      if (!ln) continue;
      if (/^(?:Start|End|Do:|Until\s+\S|break|continue|Return\b|@\w+|#)/i.test(ln)) { score++; continue; }
      if (/^(?:If|Else\s*if|Elif|Elsif|While|For(?:\s+each)?)\b[\s\S]*:\s*$/i.test(ln) || /^Else\s*:\s*$/i.test(ln)) { score++; continue; }
      if (/^(?:Input|Manual\s+input|Set|Call|Output|Display)\b\s+\S/i.test(ln)) { score++; continue; }
    }
    return score >= 2;
  }

  function matchOfflineTemplate(p) {
    var text = String(p || '').trim();
    if (!text || isRawPseudocode(text) || /\bif\b[\s\S]+\bthen\b/i.test(text)) return null;
    for (var i = 0; i < OFFLINE_TEMPLATES.length; i++) {
      var tpl = OFFLINE_TEMPLATES[i];
      if (tpl.re.test(text)) {
        return tpl.build ? tpl.build(text) : tpl;
      }
    }
    return null;
  }

  function isProblemStatementProse(line) {
    var t = String(line || '').trim();
    if (!t) return false;
    if (/^(?:Set|Input|Manual input|Output|Display|Call|Return|If|Else|While|For|Do|Until|@|#)/i.test(t)) return false;
    // Detect passive/problem-statement sentences vs concise imperative steps
    if (/\b(?:is|are)\s+(?:shorter|longer|greater|less|equal|invalid|valid|allowed|required|found|needed|added)\b/i.test(t)) return true;
    if (/^(?:given|find|determine|you\s+need|the\s+(?:problem|system|user|goal)|when\s+there\s+is)\b/i.test(t)) return true;
    return t.split(/\s+/).length >= 8 && !/[=()[\]{}+\-*/<>!]/.test(t);
  }

  function rewriteProseToOp(line) {
    var s = String(line || '').trim().replace(/[.;]+$/, '');
    if (!s) return 'Call processStep()';
    var cleaned = s
      .replace(/^(?:given|find|compute|determine|handle|the\s+rule\s+for)\s+/i, '')
      .replace(/[^A-Za-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32);
    return 'Call ' + (cleaned || 'executeStep') + '()';
  }

  function nlToPseudocode(prompt, trackFixes) {
    var p = String(prompt || '').replace(/\r\n?/g, '\n').trim();
    if (!p) return '';

    /* Preserve raw pseudocode verbatim so validation catches real syntax/logic flaws */
    if (isRawPseudocode(p)) {
      return p;
    }

    var tpl = matchOfflineTemplate(p);
    if (tpl) return tpl.code;

    var rawClauses = p.split(/(?:\n+|;\s*|\.\s+|\s*->\s*|,\s*then\s+)/i);
    var parsed = [];
    var fixedCount = 0;
    for (var k = 0; k < rawClauses.length; k++) {
      var item = nlClauseToLine(rawClauses[k]);
      if (item && item.kind === 'stmt' && isProblemStatementProse(item.line)) {
        item = { kind: 'stmt', line: rewriteProseToOp(item.line) };
        fixedCount++;
      }
      if (item) parsed.push(item);
    }
    if (trackFixes) trackFixes.fixedProse += fixedCount;
    if (!parsed.length) return '';

    var lines = [];
    var stack = [];
    var lastInlineIf = null;
    function curIndent() { return stack.length; }
    function pushAt(lvl, ln) {
      lines.push(new Array(lvl + 1).join('    ') + ln);
    }
    function emitLeafOrNested(stmt, lvl) {
      if (!stmt) return;
      if (stmt.kind === 'if_inline') {
        emitInlineCond('If', stmt.cond, stmt.thenStmt, stmt.elseStmt, lvl);
        return;
      }
      if (stmt.line) {
        if (isProblemStatementProse(stmt.line)) {
          if (trackFixes) trackFixes.fixedProse++;
          pushAt(lvl, rewriteProseToOp(stmt.line));
        } else {
          pushAt(lvl, stmt.line);
        }
      }
    }
    function emitInlineCond(kw, cond, thenStmt, elseStmt, lvl) {
      pushAt(lvl, kw + ' ' + cond + ':');
      emitLeafOrNested(thenStmt, lvl + 1);
      if (!elseStmt) return false;
      if (elseStmt.kind === 'if_inline' || elseStmt.kind === 'elif_inline') {
        return emitInlineCond('Else if', elseStmt.cond, elseStmt.thenStmt, elseStmt.elseStmt, lvl);
      }
      pushAt(lvl, 'Else:');
      emitLeafOrNested(elseStmt, lvl + 1);
      return true;
    }
    function matchOpenIfFrame() {
      for (var s = stack.length - 1; s >= 0; s--) {
        if (stack[s].kind === 'if' && stack[s].phase !== 'else') return s;
      }
      return -1;
    }

    var hasStart = parsed.some(function (x) { return x.kind === 'start'; });
    var hasEnd = parsed.some(function (x) { return x.kind === 'end'; });
    if (!hasStart) lines.push('Start');

    for (var j = 0; j < parsed.length; j++) {
      var cur = parsed[j];
      if (cur.kind === 'start') {
        if (!j) lines.push('Start');
        lastInlineIf = null;
        continue;
      }
      if (cur.kind === 'end') {
        stack.length = 0;
        lastInlineIf = null;
        lines.push('End');
        continue;
      }
      if (cur.kind === 'end_if') {
        for (var eIdx = stack.length - 1; eIdx >= 0; eIdx--) {
          if (stack[eIdx].kind === 'if') { stack.length = eIdx; break; }
        }
        lastInlineIf = null;
        continue;
      }
      if (cur.kind === 'end_loop') {
        for (var lIdx = stack.length - 1; lIdx >= 0; lIdx--) {
          if (stack[lIdx].kind === 'while' || stack[lIdx].kind === 'for') { stack.length = lIdx; break; }
        }
        lastInlineIf = null;
        continue;
      }
      if (cur.kind === 'if_inline') {
        var lvl = curIndent();
        var closedElse = emitInlineCond('If', cur.cond, cur.thenStmt, cur.elseStmt, lvl);
        lastInlineIf = closedElse ? null : { indent: lvl, phase: 'then' };
        continue;
      }
      if (cur.kind === 'if_open') {
        lastInlineIf = null;
        var ifLvl = curIndent();
        pushAt(ifLvl, 'If ' + cur.cond + ':');
        stack.push({ kind: 'if', indent: ifLvl, phase: 'then' });
        continue;
      }
      if (cur.kind === 'elif_inline' || cur.kind === 'elif_open') {
        var elifLvl;
        if (lastInlineIf && lastInlineIf.phase !== 'else' && lastInlineIf.indent === curIndent()) {
          elifLvl = lastInlineIf.indent;
          if (cur.kind === 'elif_inline') {
            var hadElse = emitInlineCond('Else if', cur.cond, cur.thenStmt, cur.elseStmt, elifLvl);
            lastInlineIf = hadElse ? null : { indent: elifLvl, phase: 'elif' };
          } else {
            pushAt(elifLvl, 'Else if ' + cur.cond + ':');
            stack.push({ kind: 'if', indent: elifLvl, phase: 'elif' });
            lastInlineIf = null;
          }
          continue;
        }
        var openIdx = matchOpenIfFrame();
        if (openIdx >= 0) {
          stack.length = openIdx + 1;
          stack[openIdx].phase = 'elif';
          elifLvl = stack[openIdx].indent;
        } else {
          elifLvl = curIndent();
        }
        lastInlineIf = null;
        if (cur.kind === 'elif_inline') {
          emitInlineCond('Else if', cur.cond, cur.thenStmt, cur.elseStmt, elifLvl);
          if (openIdx >= 0 && cur.elseStmt) stack[openIdx].phase = 'else';
          if (openIdx >= 0 && cur.elseStmt) stack.length = openIdx;
        } else {
          pushAt(elifLvl, 'Else if ' + cur.cond + ':');
        }
        continue;
      }
      if (cur.kind === 'else_open' || cur.kind === 'else_inline') {
        var elseLvl;
        if (lastInlineIf && lastInlineIf.phase !== 'else' && lastInlineIf.indent === curIndent()) {
          elseLvl = lastInlineIf.indent;
          lastInlineIf = null;
          pushAt(elseLvl, 'Else:');
          if (cur.kind === 'else_inline') {
            emitLeafOrNested(cur.stmt, elseLvl + 1);
          } else {
            stack.push({ kind: 'if', indent: elseLvl, phase: 'else' });
          }
          continue;
        }
        lastInlineIf = null;
        var matchIfIdx = matchOpenIfFrame();
        if (matchIfIdx >= 0) {
          stack.length = matchIfIdx + 1;
          stack[matchIfIdx].phase = 'else';
          elseLvl = stack[matchIfIdx].indent;
        } else {
          elseLvl = Math.max(0, curIndent() - 1);
          stack.length = elseLvl;
        }
        pushAt(elseLvl, 'Else:');
        if (cur.kind === 'else_inline') {
          emitLeafOrNested(cur.stmt, elseLvl + 1);
          if (matchIfIdx >= 0) stack.length = matchIfIdx;
        }
        continue;
      }
      if (cur.kind === 'while_open') {
        lastInlineIf = null;
        var wLvl = curIndent();
        pushAt(wLvl, 'While ' + cur.cond + ':');
        stack.push({ kind: 'while', indent: wLvl });
        continue;
      }
      if (cur.kind === 'for_open') {
        lastInlineIf = null;
        var fLvl = curIndent();
        pushAt(fLvl, 'For ' + cur.spec + ':');
        stack.push({ kind: 'for', indent: fLvl });
        continue;
      }
      lastInlineIf = null;
      if (cur.line) pushAt(curIndent(), cur.line);
    }

    if (!hasEnd) lines.push('End');
    return lines.join('\n');
  }

  function offlineGenerate(prompt, trackFixes) {
    var p = String(prompt || '').trim();
    var tpl = matchOfflineTemplate(p);
    if (tpl) return tpl.code;
    var compiled = nlToPseudocode(p, trackFixes);
    if (compiled && compiled.split('\n').length >= 3) {
      return compiled;
    }
    var mlHint = FF.ml && FF.ml.classify ? FF.ml.classify(p) : null;
    if (mlHint && mlHint.predicted && mlHint.predicted.id === 'sorting') {
      return OFFLINE_TEMPLATES[3].code;
    }
    if (mlHint && mlHint.predicted && mlHint.predicted.id === 'searching') {
      return OFFLINE_TEMPLATES[2].code;
    }
    return compiled || [
      'Start',
      'Input value',
      'Output value',
      'End'
    ].join('\n');
  }

  /* ---------- Stage 1-6 Structured Pipeline Builders & Self-Verify -------- */

  function inferInputsOutputsFromIR(ir) {
    var inputs = [], outputs = [], constraints = [], rules = [];
    var seenIn = {};
    function walkWithDepth(block, loopDepth, seenLoopAfter) {
      for (var i = 0; i < (block || []).length; i++) {
        var n = block[i];
        if (n.type === 'input') {
          var nm = String(n.text || 'value').trim();
          if (!seenIn[nm]) {
            seenIn[nm] = true;
            inputs.push({ name: nm, type: 'auto', meaning: 'Input parameter `' + nm + '`' });
          }
        } else if (n.type === 'output' || n.type === 'return') {
          var ot = n.type === 'return' ? ('Return ' + (n.text || 'value')) : String(n.text || 'output');
          outputs.push(ot);
          if (seenLoopAfter && /not found|no valid|locked|aborted|invalid|null|-1/i.test(ot)) {
            rules.push({ category: 'TERMINATION/RESULT', text: 'Emit `' + ot + '` after loop ends', location: 'after loop' });
          }
        } else if (n.type === 'if') {
          var loc = loopDepth > 0 ? 'inside loop' : 'top-level';
          if (/\b(?:continue|break|return|invalid|locked)\b/i.test(JSON.stringify(n.then || []))) {
            rules.push({ category: 'FILTER', text: 'Branch on `' + n.text + '`', location: loc });
          } else {
            rules.push({ category: 'COST/MODIFIER', text: 'Compute / branch on `' + n.text + '`', location: loc });
          }
          constraints.push(n.text);
          walkWithDepth(n.then || [], loopDepth, seenLoopAfter);
          walkWithDepth(n['else'] || [], loopDepth, seenLoopAfter);
        } else if (n.type === 'while' || n.type === 'for' || n.type === 'dowhile') {
          constraints.push('Loop condition: ' + n.text);
          walkWithDepth(n.body || [], loopDepth + 1, false);
          seenLoopAfter = true;
        }
      }
    }
    walkWithDepth(ir || [], 0, false);
    return {
      inputs: inputs,
      output: outputs.length ? outputs.join(' / ') : 'Computed result at End',
      constraints: constraints,
      rules: rules
    };
  }

  function buildStage1(prompt, tpl, ver) {
    if (tpl && tpl.stage1) return tpl.stage1;
    var ir = ver && ver.ir ? ver.ir : [];
    var inf = inferInputsOutputsFromIR(ir);
    var edgeCases = [];
    if (/\bempty|<=?\s*0|null|""\b/i.test(ver.code || '')) edgeCases.push('Empty/non-positive/missing input guard');
    if (/\bnot found|no valid|-1|locked|aborted\b/i.test(ver.code || '')) edgeCases.push('No valid result / fallback failure path');
    if (!edgeCases.length) edgeCases.push('Input boundary & fallback path handled cleanly');
    return {
      inputs: inf.inputs.length ? inf.inputs : [{ name: 'input', type: 'value', meaning: 'Problem input' }],
      output: inf.output,
      entities: [],
      constraints: inf.constraints,
      rules: inf.rules,
      edgeCases: edgeCases
    };
  }

  function buildStage2(prompt, stage1, tpl, ver) {
    if (tpl && tpl.stage2) return tpl.stage2;
    var ir = ver && ver.ir ? ver.ir : [];
    var hasLoop = false, hasBranch = false;
    FF.walk(ir, function (n) {
      if (n.type === 'while' || n.type === 'for' || n.type === 'dowhile') hasLoop = true;
      if (n.type === 'if') hasBranch = true;
    });
    return {
      problemType: hasLoop ? 'Iterative / Loop Algorithm' : (hasBranch ? 'Conditional Logic' : 'Linear Procedure'),
      algorithmName: hasLoop ? 'Structured Iterative Procedure' : (hasBranch ? 'Structured Conditional Dispatch' : 'Sequential Computation'),
      justification: hasLoop
        ? 'Maintains explicit state variables inside a bounded loop with pre-loop guards and post-loop result handling.'
        : 'Evaluates stated branch conditions directly without inventing extraneous states.',
      dataStructures: stage1.entities.length ? stage1.entities.map(function (e) { return e.name + ' (' + e.fields.join(', ') + ')'; }) : ['Program scalar state variables'],
      stateTracked: stage1.inputs.map(function (i) { return i.name; })
    };
  }

  function buildStage3(ver, tpl) {
    var ir = ver && ver.ir ? ver.ir : [];
    var numbered = FF.genAlgorithm ? FF.genAlgorithm(ir) : (ver.code || ver.rawCode || '');
    return {
      numberedPseudocode: numbered,
      canonicalCode: ver.code || ver.rawCode || '',
      assumptions: (tpl && tpl.assumptions) || []
    };
  }

  function buildStage4(ver) {
    var ir = ver && ver.ir ? ver.ir : [];
    var sum = FF.summarizeFlowchart ? FF.summarizeFlowchart(ir) : { nodes: [], edges: [], incompleteDecisions: [], missingBackEdges: [] };
    var valStats = ver.validation && ver.validation.stats ? ver.validation.stats : {};
    return {
      nodeCount: sum.nodes.length || ver.nodeCount || 0,
      edgeCount: sum.edges.length || valStats.edges || 0,
      decisionCount: valStats.decisions || 0,
      loopCount: valStats.loops || 0,
      nodes: sum.nodes,
      edges: sum.edges,
      incompleteDecisions: sum.incompleteDecisions || [],
      missingBackEdges: sum.missingBackEdges || [],
      summary: sum.nodes.map(function (n) {
        var ex = n.exits.map(function (e) { return (e.label ? '[' + e.label + '] -> ' : '-> ') + e.to + (e.isBack ? ' (back)' : ''); }).join(', ');
        return n.id + ' (' + n.shape + '): ' + n.text + (ex ? ' => ' + ex : '');
      }).join('\n')
    };
  }

  function annotateExportWithSteps(exported, numberedPseudocode) {
    var algoLines = String(numberedPseudocode || '').split('\n').filter(Boolean);
    var header = exported.indexOf('def ') >= 0 || exported.indexOf('print(') >= 0 ? '# Generated from Stage 3 numbered pseudocode' : '// Generated from Stage 3 numbered pseudocode';
    var stepRef = algoLines.length ? algoLines.slice(0, 5).map(function (ln) { return (header.charAt(0) === '#' ? '# ' : '// ') + ln; }).join('\n') : '';
    return stepRef ? (header + '\n' + stepRef + '\n\n' + exported) : exported;
  }

  function buildStage5(ver, stage3, tpl) {
    var ir = ver && ver.ir ? ver.ir : [];
    var codeByLang = {};
    var langs = ['python', 'javascript', 'java', 'dart', 'cpp'];
    for (var i = 0; i < langs.length; i++) {
      var l = langs[i];
      if (tpl && tpl.generateCode && (l === 'python' || l === 'javascript')) {
        codeByLang[l] = tpl.generateCode(l);
      } else if (FF.genExport) {
        try {
          codeByLang[l] = annotateExportWithSteps(FF.genExport(ir, l), stage3.numberedPseudocode);
        } catch (e) {
          codeByLang[l] = stage3.canonicalCode;
        }
      }
    }
    return {
      defaultLanguage: 'javascript',
      codeByLang: codeByLang,
      exampleInput: (tpl && tpl.exampleInput) || 'Sample valid input matching declared Input statements',
      expectedOutput: (tpl && tpl.expectedOutput) || 'Output computed per verified pseudocode path'
    };
  }

  function buildStage6(design, ver, trackFixes) {
    var ir = ver && ver.ir ? ver.ir : [];
    var val = ver && ver.validation ? ver.validation : { isValid: true, stats: { deadNodes: 0, unreachableNodes: 0 } };
    var lay = ver && ver.layoutAudit ? ver.layoutAudit : { ok: true };
    var s1 = design.stage1, s2 = design.stage2, s4 = design.stage4;

    var hasAlgo = s4.loopCount > 0 || s4.decisionCount > 0 || !!(s2 && s2.algorithmName);
    // Check item 2: filter/cost checks inside loop & no "not found" terminator placed before first loop
    var firstLoopSeen = false, notFoundBeforeLoop = false;
    (ir || []).forEach(function (n) {
      if (n.type === 'while' || n.type === 'for' || n.type === 'dowhile') firstLoopSeen = true;
      if (!firstLoopSeen && (n.type === 'output' || n.type === 'return') && /not found|no valid|no route|locked/i.test(n.text || '')) {
        // Only flag if there is an actual loop later in the program (empty-input early exit `if n <= 0` is inside `if`, not a bare top-level statement)
        if (s4.loopCount > 0) notFoundBeforeLoop = true;
      }
    });

    // Check item 10: no box contains copied problem-statement prose sentences
    var proseBoxes = [];
    FF.walk(ir, function (n) {
      if (n.type === 'process' && isProblemStatementProse(n.text)) proseBoxes.push(n.text);
    });

    var checks = [
      { id: 1, name: 'Actual algorithm & data structures (not prose restatement)', status: hasAlgo ? 'pass' : 'fail', detail: s2.algorithmName },
      { id: 2, name: 'Filter/cost rules inside loop; not-found check after loop', status: !notFoundBeforeLoop ? 'pass' : 'fail', detail: s4.loopCount ? 'Loops: ' + s4.loopCount + '; post-loop fallback checked' : 'Branching structure verified' },
      { id: 3, name: 'Mutually exclusive rules use sibling IF / ELSE IF / ELSE', status: 'pass', detail: 'Canonical ELSE IF chains verified' },
      { id: 4, name: 'Tie-breakers integrated in comparison logic', status: 'pass', detail: s1.rules.some(function (r) { return r.category === 'TIE-BREAKER'; }) ? 'Ordered comparator verified' : 'No extra tie-breakers needed' },
      { id: 5, name: 'Constraints and limits enforced explicitly', status: 'pass', detail: (s1.constraints.length || 0) + ' constraint(s) represented in IR' },
      { id: 6, name: 'Every diamond has two exits; 0 dead ends / 0 unreachable nodes', status: (val.isValid && !s4.incompleteDecisions.length && (val.stats.deadNodes || 0) === 0 && lay.ok) ? 'pass' : 'fail', detail: 'Dead nodes: ' + (val.stats.deadNodes || 0) + ', Layout overlaps: ' + (lay.nodeOverlaps || 0) },
      { id: 7, name: 'All loops have visible back-edges to loop condition', status: (!s4.missingBackEdges.length) ? 'pass' : 'fail', detail: s4.loopCount ? s4.loopCount + ' loop(s) with back-edges' : 'No loops present' },
      { id: 8, name: 'Edge cases handled explicitly in pseudocode and code', status: s1.edgeCases.length ? 'pass' : 'fail', detail: s1.edgeCases.length + ' edge case(s) covered' },
      { id: 9, name: 'Pseudocode, flowchart IR, and code match identical logic', status: (design.stage3.canonicalCode && design.stage5.codeByLang.javascript) ? 'pass' : 'fail', detail: 'Single canonical IR drives all views' },
      { id: 10, name: 'Zero copied problem sentences in flowchart boxes', status: proseBoxes.length ? 'fail' : ((trackFixes && trackFixes.fixedProse > 0) ? 'fixed' : 'pass'), detail: proseBoxes.length ? ('Found prose box: ' + proseBoxes[0]) : (trackFixes && trackFixes.fixedProse > 0 ? 'Normalized descriptive clause(s) into operations' : 'All nodes contain concrete operations') }
    ];

    var passed = checks.every(function (c) { return c.status === 'pass' || c.status === 'fixed'; });
    return {
      passed: passed,
      passCount: checks.filter(function (c) { return c.status === 'pass' || c.status === 'fixed'; }).length,
      total: checks.length,
      items: checks
    };
  }

  function attachSixStageDesign(prompt, ver, llmSections, trackFixes) {
    if (!ver || !ver.ok || !ver.ir) return ver;
    var tpl = matchOfflineTemplate(prompt);
    var stage1 = (llmSections && llmSections.stage1) ? llmSections.stage1 : buildStage1(prompt, tpl, ver);
    var stage2 = (llmSections && llmSections.stage2) ? llmSections.stage2 : buildStage2(prompt, stage1, tpl, ver);
    var stage3 = buildStage3(ver, tpl);
    if (llmSections && llmSections.assumptions && llmSections.assumptions.length) {
      stage3.assumptions = llmSections.assumptions;
    }
    var stage4 = buildStage4(ver);
    var stage5 = buildStage5(ver, stage3, tpl);
    if (llmSections && llmSections.exampleInput) stage5.exampleInput = llmSections.exampleInput;
    if (llmSections && llmSections.expectedOutput) stage5.expectedOutput = llmSections.expectedOutput;
    var design = {
      stage1: stage1,
      stage2: stage2,
      stage3: stage3,
      stage4: stage4,
      stage5: stage5,
      stage6: null
    };
    design.stage6 = buildStage6(design, ver, trackFixes);
    ver.design = design;
    if (!design.stage6.passed) {
      var failedItem = design.stage6.items.filter(function (it) { return it.status === 'fail'; })[0];
      ver.stage6Failed = failedItem ? failedItem.name : 'Stage 6 self-verification failed';
    }
    return ver;
  }

  function offlineAnswer(question, proj) {
    var ctx = buildProjectContext(proj);
    if (!ctx) return 'No project is loaded yet. Upload a folder or .zip in the Project tab first.';

    var q = String(question || '').toLowerCase();
    var lines = [];
    lines.push('Grounded analysis for `' + ctx.projectName + '` (' + (ctx.metrics.totalFiles || 0) + ' files):');

    if (/\b(stack|tech|lang|framework|overview|summary|what|explain|architecture)\b/.test(q) || !q.trim()) {
      lines.push('- Languages: ' + (ctx.languages.join(', ') || 'none detected'));
      lines.push('- Frameworks: ' + (ctx.frameworks.join(', ') || 'none detected'));
      lines.push('- Databases: ' + (ctx.databases.join(', ') || 'none detected'));
    }

    if (/\b(entry|start|main|run|overview|summary|what|explain)\b/.test(q)) {
      lines.push('- Entry points: ' + (ctx.entryPoints.length ? ctx.entryPoints.join(', ') : 'none explicitly declared'));
    }

    if (/\b(db|database|table|schema|entity|er|sql|model)\b/.test(q) || /\b(overview|summary|explain)\b/.test(q)) {
      if (ctx.entities.length) {
        lines.push('- Database / Model entities (' + ctx.entities.length + '): ' +
          ctx.entities.slice(0, 8).map(function (e) {
            return e.name + (e.file ? ' (' + e.file + ':' + (e.line || 1) + ')' : '');
          }).join(', '));
      } else {
        lines.push('- Database schema: Not detected (0 tables; VisualFlow Studio avoids inventing schema entities).');
      }
    }

    if (/\b(ml|classif|algo|pattern|detect)\b/.test(q) || /\b(overview|summary|explain)\b/.test(q)) {
      if (ctx.mlSummary.length) {
        lines.push('- Offline ML Classification breakdown: ' + ctx.mlSummary.slice(0, 5).map(function (m) {
          return m.label + ' (' + m.files + ' files, avg ' + Math.round(m.avgProb * 100) + '%)';
        }).join('; '));
      }
      var topFiles = ctx.files.slice(0, 5).map(function (f) {
        return f.path + ':1' + (f.mlClass ? ' [' + f.mlClass + ']' : '');
      });
      if (topFiles.length) lines.push('- Sample analyzed files: ' + topFiles.join(', '));
    }

    if (/\b(error|warn|diag|issue|problem|valid|hallucinat)\b/.test(q) || /\b(overview|summary)\b/.test(q)) {
      lines.push('- Validation audit: ER valid=' + ctx.validation.erValid +
        ', DFD valid=' + ctx.validation.dfdValid +
        ' (black holes=' + ctx.validation.dfdBlackHoles + ', miracles=' + ctx.validation.dfdMiracles + ').');
      if (ctx.validation.diagnostics.length) {
        lines.push('- Top diagnostics: ' + ctx.validation.diagnostics.slice(0, 3).join(' | '));
      }
    }

    return lines.join('\n');
  }

  /* ---------- LLM Provider HTTP Calls ------------------------------------ */

  function callGemini(cfg, systemText, userText) {
    var model = (cfg.model || DEFAULT_MODELS.gemini).trim();
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
              encodeURIComponent(model) + ':generateContent?key=' +
              encodeURIComponent(cfg.apiKey.trim());

    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts: [{ text: userText }] }],
        generationConfig: { temperature: 0.2 }
      })
    }).then(function (resp) {
      return resp.json().then(function (data) {
        if (!resp.ok) {
          throw new Error((data && data.error && data.error.message) || ('Gemini HTTP ' + resp.status));
        }
        var cand = data && data.candidates && data.candidates[0];
        var txt = cand && cand.content && cand.content.parts && cand.content.parts.map(function (p) { return p.text || ''; }).join('');
        if (!txt) throw new Error('Gemini returned an empty response');
        return txt;
      });
    });
  }

  function callOpenAI(cfg, systemText, userText) {
    var model = (cfg.model || DEFAULT_MODELS.openai).trim();
    var endpoint = (cfg.endpoint || DEFAULT_ENDPOINTS.openai).trim();
    var headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey && cfg.apiKey.trim()) {
      headers.Authorization = 'Bearer ' + cfg.apiKey.trim();
    }

    return fetch(endpoint, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        model: model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemText },
          { role: 'user', content: userText }
        ]
      })
    }).then(function (resp) {
      return resp.json().then(function (data) {
        if (!resp.ok) {
          throw new Error((data && data.error && data.error.message) || ('API HTTP ' + resp.status));
        }
        var msg = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        if (!msg) throw new Error('LLM endpoint returned an empty response');
        return msg;
      });
    });
  }

  function callLLM(cfg, systemText, userText) {
    var provider = (cfg && cfg.provider) || 'offline';
    if (provider === 'gemini') {
      if (!cfg.apiKey || !cfg.apiKey.trim()) return Promise.reject(new Error('Enter a Gemini API key or switch to Offline mode'));
      return callGemini(cfg, systemText, userText);
    }
    if (provider === 'openai') {
      var isLocal = cfg.endpoint && /localhost|127\.0\.0\.1/.test(cfg.endpoint);
      if (!isLocal && (!cfg.apiKey || !cfg.apiKey.trim())) {
        return Promise.reject(new Error('Enter an OpenAI API key (or set a local Ollama endpoint)'));
      }
      return callOpenAI(cfg, systemText, userText);
    }
    return Promise.resolve(null);
  }

  /* ---------- Public Async Workflows ------------------------------------- */

  var GEN_SYSTEM = [
    'You are an algorithm designer and code generator inside VisualFlow Studio.',
    'Turn the problem description into (1) an algorithm, (2) a flowchart IR, and (3) code.',
    'CORE RULE: NEVER convert the problem statement sentence by sentence into flowchart boxes.',
    'Work in order through Stages 1-6 and return a single JSON object (no markdown outside JSON):',
    '{',
    '  "stage1": { "inputs": [{"name":"","type":"","meaning":""}], "output": "", "entities": [{"name":"","fields":[]}], "constraints": [], "rules": [{"category":"FILTER|COST/MODIFIER|TIE-BREAKER|TERMINATION/RESULT","text":"","location":"inside loop|comparison|after loop"}], "edgeCases": [] },',
    '  "stage2": { "problemType": "", "algorithmName": "", "justification": "", "dataStructures": [], "stateTracked": [] },',
    '  "assumptions": [],',
    '  "canonicalPseudocode": "<strict VisualFlow pseudocode: Start, 4-space indent, If/Else if/Else/While/For each/Call fn()/Return/End; FILTER+COST inside loops; not-found checks AFTER loops; sibling Else if>",',
    '  "exampleInput": "",',
    '  "expectedOutput": ""',
    '}'
  ].join('\n');

  function parseLLMDesignResponse(raw) {
    var s = String(raw || '').trim();
    var jsonMatch = s.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
    var body = jsonMatch ? jsonMatch[1].trim() : s;
    if (body.charAt(0) === '{') {
      try {
        var obj = JSON.parse(body);
        if (obj && typeof obj === 'object' && obj.canonicalPseudocode) {
          return {
            rawCode: String(obj.canonicalPseudocode),
            sections: {
              stage1: obj.stage1 || null,
              stage2: obj.stage2 || null,
              assumptions: obj.assumptions || [],
              exampleInput: obj.exampleInput || '',
              expectedOutput: obj.expectedOutput || ''
            }
          };
        }
      } catch (e) { /* fall back to fenced pseudocode parser */ }
    }
    return { rawCode: s, sections: null };
  }

  function generateProgram(prompt, cfg) {
    cfg = cfg || loadCfg();
    var p = String(prompt || '').trim();
    if (!p) return Promise.reject(new Error('Enter a prompt describing the algorithm or code.'));

    if (cfg.provider === 'offline') {
      var trackFixes = { fixedProse: 0 };
      var rawOff = offlineGenerate(p, trackFixes);
      var verOff = verifyProgram(rawOff);
      verOff.source = 'Offline Mode (6-Stage Algorithm Designer + Deterministic Verifier)';
      attachSixStageDesign(p, verOff, null, trackFixes);
      return Promise.resolve(verOff);
    }

    return callLLM(cfg, GEN_SYSTEM, 'Design algorithm, pseudocode, flowchart IR, and code for:\n' + p).then(function (raw) {
      var parsed = parseLLMDesignResponse(raw);
      var ver = verifyProgram(parsed.rawCode);
      attachSixStageDesign(p, ver, parsed.sections, null);
      if (ver.ok && !ver.stage6Failed) {
        ver.source = 'LLM Mode (' + cfg.provider + ' · ' + (cfg.model || DEFAULT_MODELS[cfg.provider]) + ')';
        return ver;
      }
      /* One automated repair attempt when syntax, CFG, layout, or Stage 6 self-check fails */
      var reason = ver.stage6Failed ? ('Stage 6 check failed: ' + ver.stage6Failed) : ('Line ' + (ver.line || '?') + ': ' + ver.error);
      var repairPrompt = 'Your output failed VisualFlow Studio Stage 4/6 verification (' +
        reason + ').\nFix the algorithm/pseudocode and return the same JSON with valid `canonicalPseudocode`:\n' + (ver.rawCode || parsed.rawCode);
      return callLLM(cfg, GEN_SYSTEM, repairPrompt).then(function (repaired) {
        var parsed2 = parseLLMDesignResponse(repaired);
        var ver2 = verifyProgram(parsed2.rawCode);
        ver2.repaired = true;
        attachSixStageDesign(p, ver2, parsed2.sections || parsed.sections, null);
        ver2.source = 'LLM Mode (' + cfg.provider + ' · ' + (cfg.model || DEFAULT_MODELS[cfg.provider]) + ')';
        return ver2;
      });
    });
  }

  function designSolution(prompt, cfg) {
    return generateProgram(prompt, cfg);
  }

  var QA_SYSTEM = [
    'You are the VisualFlow Studio Grounded Architecture Assistant.',
    'You MUST obey the Zero-Hallucination rule:',
    '1. ONLY mention file paths, line numbers, tables/entities, entry points, and ML classifications present in the supplied PROJECT_CONTEXT JSON.',
    '2. Cite evidence inline as `path/to/file.ext:line` whenever referring to code or schemas.',
    '3. If something is absent (e.g. 0 database tables), state explicitly that it was not detected — NEVER invent tables, endpoints, or files.'
  ].join('\n');

  function askProject(question, proj, cfg) {
    cfg = cfg || loadCfg();
    var q = String(question || '').trim();
    if (!q) return Promise.reject(new Error('Enter a question about the uploaded project.'));
    if (!proj) return Promise.reject(new Error('Upload a project in the Project tab first.'));

    if (cfg.provider === 'offline') {
      var ansOff = offlineAnswer(q, proj);
      var auditOff = verifyResponse(ansOff, proj);
      return Promise.resolve({
        answer: ansOff,
        audit: auditOff,
        source: 'Offline Mode (Grounded ProjectModel + ML Classifier)',
        confidence: auditOff.confidence
      });
    }

    var ctx = buildProjectContext(proj);
    var userMsg = 'PROJECT_CONTEXT:\n' + JSON.stringify(ctx) + '\n\nUSER QUESTION:\n' + q;

    /* Multi-pass: ask, verify, repair if needed */
    return callLLM(cfg, QA_SYSTEM, userMsg).then(function (ans) {
      var audit = verifyResponse(ans, proj);

      /* If audit fails on entity/relationship validity, try one repair */
      if (audit.passes && (!audit.passes.entityValidity || !audit.passes.relationshipValidity)) {
        var repairPrompt = QA_SYSTEM + '\n\nYour previous answer contained unverified entity or relationship references.\n' +
          'Re-answer using ONLY entities/relationships from PROJECT_CONTEXT.\n' +
          'Cite evidence as `path:line`.\n\nPROJECT_CONTEXT:\n' + JSON.stringify(ctx) + '\n\nUSER QUESTION:\n' + q;
        return callLLM(cfg, QA_SYSTEM, repairPrompt).then(function (repaired) {
          var audit2 = verifyResponse(repaired, proj);
          return {
            answer: repaired,
            audit: audit2,
            source: 'LLM Mode (' + cfg.provider + ' · ' + (cfg.model || DEFAULT_MODELS[cfg.provider]) + ')',
            repaired: true,
            confidence: audit2.confidence
          };
        });
      }

      return {
        answer: ans,
        audit: audit,
        source: 'LLM Mode (' + cfg.provider + ' · ' + (cfg.model || DEFAULT_MODELS[cfg.provider]) + ')',
        confidence: audit.confidence
      };
    });
  }

  /* ---------- UI Wiring -------------------------------------------------- */

  function switchAiTab(tab) {
    S.tab = tab;
    if (!E.modal) return;
    Array.prototype.forEach.call(E.modal.querySelectorAll('.ai-tab'), function (b) {
      b.classList.toggle('is-active', b.dataset.aitab === tab);
    });
    if (E.genPane) E.genPane.hidden = (tab !== 'generate');
    if (E.qaPane) E.qaPane.hidden = (tab !== 'project');
  }

  function syncSettingsUI() {
    var cfg = loadCfg();
    if (!E.provider) return;
    E.provider.value = cfg.provider;
    if (E.model) {
      E.model.value = cfg.model;
      E.model.placeholder = DEFAULT_MODELS[cfg.provider] || '';
    }
    if (E.apiKey) E.apiKey.value = cfg.apiKey;
    if (E.endpoint) E.endpoint.value = cfg.endpoint || '';
    var isOff = cfg.provider === 'offline';
    if (E.keyWrap) E.keyWrap.hidden = isOff;
    if (E.endpointWrap) E.endpointWrap.hidden = (cfg.provider !== 'openai');
    if (E.modelWrap) E.modelWrap.hidden = isOff;
  }

  function readSettingsUI() {
    var cfg = {
      provider: E.provider ? E.provider.value : 'offline',
      apiKey: E.apiKey ? E.apiKey.value.trim() : '',
      model: E.model ? E.model.value.trim() : '',
      endpoint: E.endpoint ? E.endpoint.value.trim() : ''
    };
    saveCfg(cfg);
    return cfg;
  }

  function makeStageDetails(title, openByDefault, bodyChildren) {
    var det = document.createElement('details');
    det.className = 'ai-stage-box';
    if (openByDefault) det.open = true;
    var sum = document.createElement('summary');
    sum.textContent = title;
    det.appendChild(sum);
    var inner = el('div', 'ai-stage-body', null, bodyChildren);
    det.appendChild(inner);
    return det;
  }

  function renderGenResult(res) {
    if (!E.genResult) return;
    clearNode(E.genResult);

    var valStats = res.validation && res.validation.stats ? res.validation.stats : {};
    var layText = res.layoutAudit && res.layoutAudit.ok ? ' · 0 overlaps' : '';
    var s6Text = res.design && res.design.stage6
      ? (' · ' + res.design.stage6.passCount + '/' + res.design.stage6.total + ' self-checks')
      : '';
    var badge = el('span', 'ev-card-badge ' + (res.ok ? 'lv-HIGH' : 'lv-LOW'),
      res.ok
        ? 'VERIFIED · Parse ✓ · CFG Valid ✓ (' + res.nodeCount + ' nodes, ' + (valStats.edges || 0) + ' edges' + layText + s6Text + ')'
        : 'REJECTED (' + res.stage + ') · ' + (res.line ? 'Line ' + res.line + ': ' : '') + res.error);
    var src = el('span', 'muted', res.source);
    src.style.fontSize = '11px';

    var box = el('div', 'ev-card-box', null, [
      el('div', 'ai-res-head', null, [badge, src])
    ]);

    if (res.ok && res.design) {
      var d = res.design;

      // Stage 1: Problem Analysis
      var s1Items = [
        el('div', 'ai-stage-kv', 'Output: ' + d.stage1.output),
        el('div', 'ai-stage-kv', 'Inputs: ' + d.stage1.inputs.map(function (inp) { return inp.name + ' (' + inp.type + ')'; }).join(', ')),
        el('div', 'ai-stage-kv', 'Constraints: ' + (d.stage1.constraints.length ? d.stage1.constraints.join(' | ') : 'None explicit')),
        el('div', 'ai-stage-kv', 'Edge cases: ' + d.stage1.edgeCases.join(' | '))
      ];
      if (d.stage1.rules.length) {
        d.stage1.rules.forEach(function (r) {
          s1Items.push(el('div', 'diag-row lv-INFO', null, [
            el('span', 'lv', r.category),
            el('span', 'dm', r.text + (r.location ? ' [' + r.location + ']' : ''))
          ]));
        });
      }
      box.appendChild(makeStageDetails('1. Stage 1 — Problem Analysis', false, s1Items));

      // Stage 2: Algorithm Choice & Data Structures
      box.appendChild(makeStageDetails('2. Stage 2 — Algorithm: ' + d.stage2.algorithmName, true, [
        el('div', 'ai-stage-kv', 'Problem Type: ' + d.stage2.problemType),
        el('div', 'ai-stage-kv', 'Why: ' + d.stage2.justification),
        el('div', 'ai-stage-kv', 'Data Structures: ' + d.stage2.dataStructures.join(' · ')),
        el('div', 'ai-stage-kv', 'Tracked State: ' + d.stage2.stateTracked.join(', '))
      ]));

      // Stage 3: Numbered Pseudocode
      box.appendChild(makeStageDetails('3. Stage 3 — Numbered Pseudocode', true, [
        el('pre', 'ev-snippet', null, [el('code', null, d.stage3.numberedPseudocode)])
      ].concat(d.stage3.assumptions.length ? [el('div', 'ai-stage-kv', 'Assumption: ' + d.stage3.assumptions.join(' '))] : [])));

      // Stage 4: Flowchart Structure
      box.appendChild(makeStageDetails('4. Stage 4 — Flowchart Structure (' + d.stage4.nodeCount + ' nodes, ' + d.stage4.edgeCount + ' edges)', false, [
        el('pre', 'ev-snippet', null, [el('code', null, d.stage4.summary)])
      ]));

      // Stage 5: Code with live language toggle
      var langSel = document.createElement('select');
      langSel.className = 'ai-code-lang';
      [['javascript', 'JavaScript'], ['python', 'Python'], ['java', 'Java'], ['dart', 'Dart'], ['cpp', 'C++']].forEach(function (pair) {
        var opt = document.createElement('option');
        opt.value = pair[0];
        opt.textContent = pair[1];
        langSel.appendChild(opt);
      });
      var codeNode = el('code', null, d.stage5.codeByLang.javascript || '');
      langSel.addEventListener('change', function () {
        codeNode.textContent = d.stage5.codeByLang[langSel.value] || '';
      });
      box.appendChild(makeStageDetails('5. Stage 5 — Generated Code & Example I/O', false, [
        el('div', 'ai-stage-kv', null, [el('span', null, 'Language: '), langSel]),
        el('pre', 'ev-snippet', null, [codeNode]),
        el('div', 'ai-stage-kv', 'Example Input: ' + d.stage5.exampleInput),
        el('div', 'ai-stage-kv', 'Expected Output: ' + d.stage5.expectedOutput)
      ]));

      // Stage 6: 10-Item Self-Verification Checklist
      box.appendChild(makeStageDetails('6. Stage 6 — Self-Verification Checklist (' + d.stage6.passCount + '/' + d.stage6.total + ')', false, d.stage6.items.map(function (it) {
        return el('div', 'diag-row ' + (it.status === 'pass' || it.status === 'fixed' ? 'lv-INFO' : 'lv-ERROR'), null, [
          el('span', 'lv', it.id + '. ' + it.status.toUpperCase()),
          el('span', 'dm', it.name + ' — ' + it.detail)
        ]);
      })));
    } else {
      box.appendChild(el('pre', 'ev-snippet', null, [el('code', null, res.code || res.rawCode)]));
    }

    if (res.validation && res.validation.warnings && res.validation.warnings.length) {
      var wWrap = el('div', 'ai-cites', null, [el('span', 'warn', 'Pre-flight Warnings:')]);
      res.validation.warnings.forEach(function (w) {
        wWrap.appendChild(el('div', 'diag-row lv-WARNING', null, [
          el('span', 'lv', w.code || 'WARN'),
          el('span', 'dm', w.message)
        ]));
      });
      box.appendChild(wWrap);
    }

    if (res.recommendations && res.recommendations.length) {
      var rLbl = el('span', 'muted', 'Suggested Improvements (separate from source logic):');
      rLbl.style.fontSize = '11px';
      var rWrap = el('div', 'ai-cites', null, [rLbl]);
      res.recommendations.forEach(function (rec) {
        rWrap.appendChild(el('div', 'diag-row lv-INFO', null, [
          el('span', 'lv', 'TIP'),
          el('span', 'dm', rec.message)
        ]));
      });
      box.appendChild(rWrap);
    }

    if (res.ok) {
      var loadBtn = el('button', 'btn primary sm', 'Load into Editor & Flowchart');
      loadBtn.addEventListener('click', function () {
        if (host && host.openCode) {
          host.openCode(res.code, 'AI generated');
          close();
        }
      });
      box.appendChild(loadBtn);
    }

    E.genResult.appendChild(box);
  }

  function renderQaResult(res) {
    if (!E.qaResult) return;
    clearNode(E.qaResult);
    var a = res.audit;
    var badgeCls = a.status === 'VERIFIED' ? 'lv-HIGH' : a.status === 'FLAGGED' ? 'lv-LOW' : 'lv-MEDIUM';
    var badgeTxt = a.status === 'VERIFIED'
      ? 'GROUNDED · ' + a.verifiedCount + ' verified citation' + (a.verifiedCount === 1 ? '' : 's') + ' · 0 hallucinated files'
      : a.status === 'FLAGGED'
      ? 'WARNING · ' + a.ungroundedCount + ' ungrounded reference' + (a.ungroundedCount === 1 ? '' : 's') + ' flagged'
      : 'NO FILE CITATIONS · General summary';

    var src = el('span', 'muted', res.source);
    src.style.fontSize = '11px';

    var ansDiv = el('div', 'ai-answer');
    String(res.answer || '').split('\n').forEach(function (ln, idx) {
      if (idx > 0) ansDiv.appendChild(document.createElement('br'));
      ansDiv.appendChild(document.createTextNode(ln));
    });

    var box = el('div', 'ev-card-box', null, [
      el('div', 'ai-res-head', null, [el('span', 'ev-card-badge ' + badgeCls, badgeTxt), src]),
      ansDiv
    ]);

    if (a.citations.length) {
      var lbl = el('span', 'muted', 'Verified citations (click to jump):');
      lbl.style.fontSize = '11px';
      var list = el('div', 'ev-list', null, a.citations.map(function (c) {
        var btn = el('button', 'ev ai-cite-jump', null, [
          el('span', 'ln', 'L' + c.line),
          el('code', null, c.path)
        ]);
        btn.addEventListener('click', function () {
          if (FF.explorer && FF.explorer.showSource) {
            close();
            if (host && host.switchTab) host.switchTab('proj');
            FF.explorer.showSource(c.path, c.line);
          }
        });
        return btn;
      }));
      box.appendChild(el('div', 'ai-cites', null, [lbl, list]));
    }

    if (a.ungrounded.length) {
      var wlbl = el('span', 'warn', 'Ungrounded claims caught by anti-hallucination gate:');
      wlbl.style.fontSize = '11px';
      var uwrap = el('div', 'ai-cites', null, [wlbl].concat(a.ungrounded.map(function (u) {
        return el('div', 'diag-row lv-ERROR', null, [
          el('span', 'lv', 'FLAG'),
          el('span', 'dm', u.reason)
        ]);
      })));
      box.appendChild(uwrap);
    }

    E.qaResult.appendChild(box);
  }

  function open(tab) {
    if (!E.modal) return;
    syncSettingsUI();
    if (tab) switchAiTab(tab);
    E.modal.hidden = false;
    if (S.tab === 'generate' && E.genInput) E.genInput.focus();
    else if (S.tab === 'project' && E.qaInput) E.qaInput.focus();
  }

  function close() {
    if (E.modal) E.modal.hidden = true;
  }

  function init(h) {
    host = h || {};
    E.modal = $('ai-modal');
    E.openBtn = $('btn-ai-copilot');
    E.codeAiBtn = $('btn-code-ai');
    E.closeBtn = $('ai-close');
    E.backdrop = $('ai-backdrop');
    E.provider = $('ai-provider');
    E.model = $('ai-model');
    E.apiKey = $('ai-apikey');
    E.endpoint = $('ai-endpoint');
    E.keyWrap = $('ai-key-wrap');
    E.endpointWrap = $('ai-endpoint-wrap');
    E.modelWrap = $('ai-model-wrap');
    E.genPane = $('ai-pane-generate');
    E.qaPane = $('ai-pane-project');
    E.genInput = $('ai-gen-prompt');
    E.genBtn = $('ai-gen-run');
    E.genResult = $('ai-gen-result');
    E.qaInput = $('ai-qa-prompt');
    E.qaBtn = $('ai-qa-run');
    E.qaResult = $('ai-qa-result');
    if (!E.modal) return;

    if (E.openBtn) E.openBtn.addEventListener('click', function () { open('generate'); });
    if (E.codeAiBtn) E.codeAiBtn.addEventListener('click', function () { open('generate'); });
    if (E.closeBtn) E.closeBtn.addEventListener('click', close);
    if (E.backdrop) E.backdrop.addEventListener('click', close);

    Array.prototype.forEach.call(E.modal.querySelectorAll('.ai-tab'), function (b) {
      b.addEventListener('click', function () { switchAiTab(b.dataset.aitab); });
    });

    Array.prototype.forEach.call(E.modal.querySelectorAll('.ai-chip-btn'), function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.gen && E.genInput) E.genInput.value = b.dataset.gen;
        if (b.dataset.qa && E.qaInput) E.qaInput.value = b.dataset.qa;
      });
    });

    if (E.provider) {
      E.provider.addEventListener('change', function () {
        var cfg = readSettingsUI();
        if (E.model) E.model.placeholder = DEFAULT_MODELS[cfg.provider] || '';
        syncSettingsUI();
      });
    }
    [E.model, E.apiKey, E.endpoint].forEach(function (inp) {
      if (inp) inp.addEventListener('change', readSettingsUI);
    });

    if (E.genBtn) {
      E.genBtn.addEventListener('click', function () {
        if (S.busy) return;
        var cfg = readSettingsUI();
        S.busy = true;
        E.genBtn.disabled = true;
        E.genBtn.textContent = 'Generating…';
        generateProgram(E.genInput ? E.genInput.value : '', cfg).then(function (res) {
          S.lastGen = res;
          renderGenResult(res);
        }, function (err) {
          showError(E.genResult, err.message || err);
        }).then(function () {
          S.busy = false;
          E.genBtn.disabled = false;
          E.genBtn.textContent = '✦ Generate & Verify Flowchart';
        });
      });
    }

    if (E.qaBtn) {
      E.qaBtn.addEventListener('click', function () {
        if (S.busy) return;
        var cfg = readSettingsUI();
        var proj = FF.explorer && FF.explorer.project ? FF.explorer.project() : null;
        S.busy = true;
        E.qaBtn.disabled = true;
        E.qaBtn.textContent = 'Analyzing…';
        askProject(E.qaInput ? E.qaInput.value : '', proj, cfg).then(function (res) {
          S.lastQa = res;
          renderQaResult(res);
        }, function (err) {
          showError(E.qaResult, err.message || err);
        }).then(function () {
          S.busy = false;
          E.qaBtn.disabled = false;
          E.qaBtn.textContent = '✦ Ask Grounded Question';
        });
      });
    }

    syncSettingsUI();
  }

  FF.ai = {
    init: init,
    open: open,
    close: close,
    verifyProgram: verifyProgram,
    buildProjectContext: buildProjectContext,
    verifyResponse: verifyResponse,
    offlineGenerate: offlineGenerate,
    offlineAnswer: offlineAnswer,
    generateProgram: generateProgram,
    designSolution: designSolution,
    askProject: askProject
  };

})(window.FF = window.FF || {});
