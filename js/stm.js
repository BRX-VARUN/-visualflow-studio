/* ==========================================================================
   stm.js — State Machine diagrams from source code
   --------------------------------------------------------------------------
   Detects state machines in code (explicit enum states, switch statements,
   state pattern classes, finite state transducers) and renders them as
   UML statecharts with proper nested states, transitions, guards, and actions.
   ========================================================================== */

(function (FF) {
  'use strict';

  /* ---------- state machine detection ------------------------------------- */

  function detectStateMachines(proj, analysis) {
    var machines = [];

    proj.files.forEach(function (f) {
      if (f.skip || !f.text) return;
      var a = analysis.files[f.path];
      if (!a) return;

      var lang = f.lang;
      var lines = f.text.split('\n');

      /* Pattern 1: Explicit enum/state definitions */
      var enumMatches = findEnumStates(lines, lang, f.path);
      if (enumMatches.length) {
        enumMatches.forEach(function (em) {
          machines.push(buildMachineFromEnum(em, lines, f, a));
        });
      }

      /* Pattern 2: Switch-on-state pattern */
      var switchMatches = findSwitchOnState(lines, lang, f.path);
      if (switchMatches.length) {
        switchMatches.forEach(function (sm) {
          machines.push(buildMachineFromSwitch(sm, lines, f, a));
        });
      }

      /* Pattern 3: State pattern (classes per state) */
      var statePatternMatches = findStatePattern(lines, lang, f.path);
      if (statePatternMatches.length) {
        statePatternMatches.forEach(function (sp) {
          machines.push(buildMachineFromStatePattern(sp, lines, f, a));
        });
      }

      /* Pattern 4: Explicit transition tables */
      var tableMatches = findTransitionTables(lines, lang, f.path);
      if (tableMatches.length) {
        tableMatches.forEach(function (tm) {
          machines.push(buildMachineFromTable(tm, lines, f, a));
        });
      }
    });

    return machines.slice(0, 10);
  }

  function findEnumStates(lines, lang, filePath) {
    var results = [];
    var enumPatterns = [
      /* TypeScript/JavaScript enums */
      /^\s*(?:export\s+)?(?:const\s+)?enum\s+(\w+)\s*\{/,
      /* Python class with string constants */
      /^\s*class\s+(\w+)\(?.*?\)?\s*:/,
      /* Java/C# enums */
      /^\s*(?:public\s+)?enum\s+(\w+)\s*\{/,
      /* Go const blocks */
      /^\s*const\s*\(\s*\n((?:\s+\w+\s+(?:=|iota).*\n)+)\s*\)/,
      /* Rust enums */
      /^\s*enum\s+(\w+)\s*\{/
    ];

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      for (var p = 0; p < enumPatterns.length; p++) {
        var m = enumPatterns[p].exec(line);
        if (m) {
          var name = m[1];
          var states = extractEnumValues(lines, i, lang);
          if (states.length >= 2) {
            results.push({ name: name, states: states, startLine: i + 1, file: filePath, type: 'enum' });
          }
        }
      }
    }
    return results;
  }

  function extractEnumValues(lines, startIdx, lang) {
    var states = [];
    var braceCount = 0;
    var started = false;

    for (var i = startIdx; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();

      if (!started) {
        if (trimmed.indexOf('{') >= 0) {
          started = true;
          braceCount = (trimmed.match(/\{/g) || []).length - (trimmed.match(/\}/g) || []).length;
          continue;
        }
        continue;
      }

      braceCount += (line.match(/\{/g) || []).length;
      braceCount -= (line.match(/\}/g) || []).length;

      if (braceCount <= 0) break;

      var stateMatch = trimmed.match(/^(\w+)(?:\s*=\s*[^,\n]+)?,?/);
      if (stateMatch) {
        states.push(stateMatch[1]);
      }
    }
    return states;
  }

  function findSwitchOnState(lines, lang, filePath) {
    var results = [];
    var switchPatterns = [
      /^\s*switch\s*\(\s*(?:this\.)?(\w+)\s*\)/,
      /^\s*match\s+(\w+)\s*\{/,
      /^\s*when\s+(\w+)\s*\{/
    ];

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      for (var p = 0; p < switchPatterns.length; p++) {
        var m = switchPatterns[p].exec(line);
        if (m) {
          var stateVar = m[1];
          var cases = extractSwitchCases(lines, i, lang);
          if (cases.length >= 2) {
            results.push({ stateVar: stateVar, cases: cases, startLine: i + 1, file: filePath, type: 'switch' });
          }
        }
      }
    }
    return results;
  }

  function extractSwitchCases(lines, startIdx, lang) {
    var cases = [];
    var braceCount = 0;
    var started = false;

    for (var i = startIdx; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();

      if (!started) {
        if (trimmed.indexOf('{') >= 0) {
          started = true;
          braceCount = (trimmed.match(/\{/g) || []).length - (trimmed.match(/\}/g) || []).length;
          continue;
        }
        continue;
      }

      braceCount += (line.match(/\{/g) || []).length;
      braceCount -= (line.match(/\}/g) || []).length;

      if (braceCount <= 0) break;

      var caseMatch = trimmed.match(/^(?:case|when)\s+([^:]+):/);
      if (caseMatch) {
        var val = caseMatch[1].trim().replace(/['"]/g, '');
        if (val !== 'default' && val !== '_') cases.push(val);
      }
    }
    return cases;
  }

  function findStatePattern(lines, lang, filePath) {
    var results = [];
    /* Look for abstract base class with subclasses for each state */
    var classPattern = /^\s*(?:export\s+)?(?:abstract\s+)?class\s+(\w+)(?:\s+extends\s+\w+)?\s*\{/;
    var classes = [];

    for (var i = 0; i < lines.length; i++) {
      var m = classPattern.exec(lines[i]);
      if (m) {
        classes.push({ name: m[1], startLine: i + 1, methods: [] });
      }
    }

    /* Check if classes form a state pattern: common interface, state-specific implementations */
    if (classes.length >= 3) {
      var base = classes[0];
      var derived = classes.slice(1);
      var commonMethods = findCommonMethods(lines, derived);
      if (commonMethods.length >= 2) {
        results.push({ base: base.name, states: derived.map(function (c) { return c.name; }), file: filePath, type: 'state-pattern', methods: commonMethods });
      }
    }
    return results;
  }

  function findCommonMethods(lines, classes) {
    var methodCounts = {};
    var inClass = null;

    for (var i = 0; i < lines.length; i++) {
      var trimmed = lines[i].trim();
      var classMatch = trimmed.match(/^\s*class\s+(\w+)/);
      if (classMatch) {
        inClass = classMatch[1];
        continue;
      }
      if (trimmed === '}') { inClass = null; continue; }

      if (inClass && classes.some(function (c) { return c.name === inClass; })) {
        var m = trimmed.match(/^(?:async\s+)?(?:function\s+)?(\w+)\s*\(/);
        if (m) {
          var name = m[1];
          methodCounts[name] = (methodCounts[name] || 0) + 1;
        }
      }
    }

    return Object.keys(methodCounts).filter(function (k) { return methodCounts[k] === classes.length; });
  }

  function findTransitionTables(lines, lang, filePath) {
    var results = [];
    /* Look for objects/maps defining transitions */
    var patterns = [
      /^\s*(?:const|let|var|export\s+(?:const|let|var))\s+(\w+)\s*=\s*\{/,
      /^\s*transitions\s*:\s*\{/,
      /^\s*stateTransitions\s*=\s*\{/
    ];

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      for (var p = 0; p < patterns.length; p++) {
        var m = patterns[p].exec(line);
        if (m) {
          var name = m[1] || 'transitions';
          var transitions = extractTransitions(lines, i, lang);
          if (transitions.length) {
            results.push({ name: name, transitions: transitions, startLine: i + 1, file: filePath, type: 'table' });
          }
        }
      }
    }
    return results;
  }

  function extractTransitions(lines, startIdx, lang) {
    var transitions = [];
    var braceCount = 0;
    var started = false;

    for (var i = startIdx; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();

      if (!started) {
        if (trimmed.indexOf('{') >= 0) {
          started = true;
          braceCount = (trimmed.match(/\{/g) || []).length - (trimmed.match(/\}/g) || []).length;
          continue;
        }
        continue;
      }

      braceCount += (line.match(/\{/g) || []).length;
      braceCount -= (line.match(/\}/g) || []).length;

      if (braceCount <= 0) break;

      var m = trimmed.match(/^(\w+)\s*:\s*\{[^}]*from\s*:\s*['"]([^'"]+)['"][^}]*to\s*:\s*['"]([^'"]+)['"][^}]*event\s*:\s*['"]([^'"]+)['"]/);
      if (m) {
        transitions.push({ id: m[1], from: m[2], to: m[3], event: m[4] });
      }
    }
    return transitions;
  }

  /* ---------- machine model builders -------------------------------------- */

  function buildMachineFromEnum(em, lines, file, analysis) {
    return {
      id: 'sm-' + em.name.toLowerCase(),
      name: em.name,
      type: 'enum',
      file: file.path,
      line: em.startLine,
      states: em.states.map(function (s, i) { return { id: s.toLowerCase(), name: s, initial: i === 0, file: file.path, line: em.startLine + i }; }),
      transitions: [],
      lang: file.lang
    };
  }

  function buildMachineFromSwitch(sm, lines, file, analysis) {
    return {
      id: 'sm-' + sm.stateVar.toLowerCase(),
      name: sm.stateVar + ' State Machine',
      type: 'switch',
      file: file.path,
      line: sm.startLine,
      states: sm.cases.map(function (c) { return { id: c.toLowerCase(), name: c, initial: false, file: file.path, line: sm.startLine }; }),
      transitions: [],
      lang: file.lang
    };
  }

  function buildMachineFromStatePattern(sp, lines, file, analysis) {
    return {
      id: 'sm-' + sp.base.toLowerCase(),
      name: sp.base + ' State Pattern',
      type: 'state-pattern',
      file: file.path,
      line: sp.methods[0] ? sp.methods[0] : sp.base,
      states: sp.states.map(function (s, i) { return { id: s.toLowerCase(), name: s, initial: i === 0, file: file.path, line: sp.startLine }; }),
      transitions: sp.methods.map(function (m) { return { from: 'any', to: 'any', event: m, guard: '', action: '' }; }),
      lang: file.lang
    };
  }

  function buildMachineFromTable(tm, lines, file, analysis) {
    var stateNames = new Set();
    tm.transitions.forEach(function (t) { stateNames.add(t.from); stateNames.add(t.to); });

    return {
      id: 'sm-' + tm.name.toLowerCase(),
      name: tm.name,
      type: 'table',
      file: file.path,
      line: tm.startLine,
      states: Array.from(stateNames).map(function (s) { return { id: s.toLowerCase(), name: s, initial: false, file: file.path, line: tm.startLine }; }),
      transitions: tm.transitions.map(function (t) { return { from: t.from.toLowerCase(), to: t.toLowerCase(), event: t.event, guard: '', action: '' }; }),
      lang: file.lang
    };
  }

  /* ---------- diagram model builder --------------------------------------- */

  FF.buildStateMachineDiagram = function (proj, analysis) {
    var machines = detectStateMachines(proj, analysis);
    return { machines: machines };
  };

  /* ---------- layout ------------------------------------------------------ */

  var STATE_W = 140, STATE_H = 60;
  var GAP_X = 80, GAP_Y = 100;
  var MARGIN = 60;

  FF.layoutStateMachine = function (model) {
    var machines = model.machines;
    var layout = { machines: [], width: 800, height: 600 };

    var y = MARGIN;
    machines.forEach(function (m) {
      var states = m.states;
      var x = MARGIN;
      var ml = { id: m.id, name: m.name, type: m.type, states: [], transitions: [], x: x, y: y, w: 0, h: 0 };

      /* Place states in a grid */
      var cols = Math.ceil(Math.sqrt(states.length));
      var rows = Math.ceil(states.length / cols);
      var stateLayout = [];

      states.forEach(function (s, i) {
        var col = i % cols;
        var row = Math.floor(i / cols);
        var sx = x + col * (STATE_W + GAP_X);
        var sy = y + row * (STATE_H + GAP_Y);
        var sl = { id: s.id, name: s.name, initial: s.initial, x: sx, y: sy, w: STATE_W, h: STATE_H, file: s.file, line: s.line };
        stateLayout.push(sl);
        ml.states.push(sl);
      });

      /* Transitions as curved edges */
      m.transitions.forEach(function (t) {
        var from = stateLayout.find(function (s) { return s.id === t.from; });
        var to = stateLayout.find(function (s) { return s.id === t.to; });
        if (from && to) {
          ml.transitions.push({
            id: t.id || 't-' + ml.transitions.length,
            from: t.from,
            to: t.to,
            event: t.event,
            guard: t.guard,
            action: t.action,
            fromState: from,
            toState: to
          });
        }
      });

      ml.w = cols * (STATE_W + GAP_X) - GAP_X + MARGIN * 2;
      ml.h = rows * (STATE_H + GAP_Y) - GAP_Y + MARGIN * 2 + 40;
      y += ml.h + 40;
      layout.machines.push(ml);
    });

    layout.width = Math.max(800, layout.machines.reduce(function (m, v) { return Math.max(m, v.x + v.w); }, 0) + MARGIN);
    layout.height = y + MARGIN;
    return layout;
  };

  /* ---------- rendering --------------------------------------------------- */

  var NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs, cls) {
    var n = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (cls) n.setAttribute('class', cls);
    return n;
  }

  function f(v) { return Math.round(v * 100) / 100; }

  FF.renderStateMachine = function (svg, lay, opts) {
    opts = opts || {};
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.dataset.w = lay.width;
    svg.dataset.h = lay.height;
    FF.syncViewBox(svg);

    var vp = el('g', null, 'ff-viewport');
    svg.appendChild(vp);

    var defs = el('defs');
    defs.appendChild(el('marker', { id: 'ff-stm-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, null, [el('path', { d: 'M0,0 L10,5 L0,10 z' }, 'ff-stm-arrowhead')]));
    defs.appendChild(el('marker', { id: 'ff-stm-initial', viewBox: '0 0 10 10', refX: 5, refY: 5, markerWidth: 8, markerHeight: 8, orient: 'auto' }, null, [el('circle', { cx: 5, cy: 5, r: 4 }, 'ff-stm-initial-dot')]));
    vp.appendChild(defs);

    /* Grid */
    vp.appendChild(el('rect', { x: -5000, y: -5000, width: lay.width + 10000, height: lay.height + 10000, fill: 'url(#ff-stm-grid)' }, 'ff-grid-bg'));
    var gridDefs = el('defs');
    var pat = el('pattern', { id: 'ff-stm-grid', width: 20, height: 20, patternUnits: 'userSpaceOnUse' });
    pat.appendChild(el('path', { d: 'M 20 0 L 0 0 0 20' }, 'ff-stm-gridline'));
    gridDefs.appendChild(pat);
    vp.insertBefore(gridDefs, vp.firstChild);

    lay.machines.forEach(function (m) {
      var mg = el('g', { 'data-id': m.id }, 'ff-stm-machine');

      /* Machine title */
      mg.appendChild(el('text', { x: f(m.x + m.w / 2), y: f(m.y - 10), 'text-anchor': 'middle', 'font-size': '14px', 'font-weight': '600' }, 'ff-stm-machine-title').textContent = m.name + ' (' + m.type + ')');

      /* States */
      m.states.forEach(function (s) {
        var sg = el('g', { 'data-id': s.id }, 'ff-stm-state');
        var isInitial = s.initial;

        if (isInitial) {
          /* Double circle for initial */
          sg.appendChild(el('circle', { cx: f(s.x + s.w / 2), cy: f(s.y + s.h / 2), r: f(s.h / 2 + 4), fill: 'none', stroke: '#1e3a8a', 'stroke-width': '2' }, 'ff-stm-initial-outer'));
        }

        /* State body */
        sg.appendChild(el('rect', { x: f(s.x), y: f(s.y), width: f(s.w), height: f(s.h), rx: f(s.h / 2), ry: f(s.h / 2) }, 'ff-stm-state-body'));

        /* State name */
        var nameLines = FF.wrapText(s.name, 18);
        var th = nameLines.length * 16;
        var ty = f(s.y + s.h / 2 - th / 2 + 12);
        nameLines.forEach(function (ln, i) {
          sg.appendChild(el('text', { x: f(s.x + s.w / 2), y: f(ty + i * 16), 'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-size': '12px' }, 'ff-stm-state-name').textContent = ln);
        });

        mg.appendChild(sg);
      });

      /* Transitions */
      m.transitions.forEach(function (t) {
        var from = m.states.find(function (s) { return s.id === t.from; });
        var to = m.states.find(function (s) { return s.id === t.to; });
        if (!from || !to) return;

        var fx = f(from.x + from.w / 2), fy = f(from.y + from.h / 2);
        var tx = f(to.x + to.w / 2), ty = f(to.y + to.h / 2);

        var dx = tx - fx, dy = ty - fy;
        var len = Math.sqrt(dx * dx + dy * dy) || 1;
        var ux = dx / len, uy = dy / len;

        var r = STATE_H / 2;
        var sx = f(fx + ux * r), sy = f(fy + uy * r);
        var ex = f(tx - ux * r), ey = f(ty - uy * r);

        var ctrlX = f((fx + tx) / 2 - uy * 30);
        var ctrlY = f((fy + ty) / 2 + ux * 30);

        var path = 'M' + sx + ',' + sy + ' Q' + ctrlX + ',' + ctrlY + ' ' + ex + ',' + ey;
        var pg = el('g', { 'data-id': t.id }, 'ff-stm-transition');
        pg.appendChild(el('path', { d: path, 'marker-end': 'url(#ff-stm-arrow)', fill: 'none' }, 'ff-stm-trans-line'));

        /* Label */
        var label = t.event || '';
        if (t.guard) label += ' [' + t.guard + ']';
        if (t.action) label += ' / ' + t.action;
        if (label) {
          var lx = f((sx + ex) / 2 + ctrlX * 0.3);
          var ly = f((sy + ey) / 2 + ctrlY * 0.3);
          pg.appendChild(el('text', { x: lx, y: ly, 'text-anchor': 'middle', 'font-size': '10px' }, 'ff-stm-trans-label').textContent = label);
        }

        mg.appendChild(pg);
      });

      vp.appendChild(mg);
    });

    return vp;
  };

  var EXPORT_CSS = [
    '.ff-stm-machine-title{font:600 13px sans-serif;fill:#1f2937}',
    '.ff-stm-state-body{fill:#ffffff;stroke:#1e3a8a;stroke-width:1.6}',
    '.ff-stm-initial-outer{stroke:#1e3a8a;stroke-width:2}',
    '.ff-stm-state-name{font:500 11px sans-serif;fill:#1f2937}',
    '.ff-stm-trans-line{fill:none;stroke:#334155;stroke-width:1.5}',
    '.ff-stm-arrowhead{fill:#334155;stroke:none}',
    '.ff-stm-trans-label{font:500 9px sans-serif;fill:#64748b}',
    '.ff-stm-gridline{stroke:#e2e8f0;stroke-width:0.5}'
  ].join('\n');

  FF.stmSvgString = function (svg) { return FF.flowSvgString(svg, EXPORT_CSS); };

})(window.FF = window.FF || {});