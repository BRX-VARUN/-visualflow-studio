/* ==========================================================================
   seq.js — Sequence diagrams from source code
   --------------------------------------------------------------------------
   Extracts lifelines (classes, modules, services) and messages (calls,
   async/await, events, callbacks) from analyzed source files. Builds a
   UML-style sequence diagram with proper activation bars, return arrows,
   and async markers.
   ========================================================================== */

(function (FF) {
  'use strict';

  /* ---------- lifeline discovery ------------------------------------------ */

  function findLifelines(proj, analysis) {
    var lifelines = [];
    var seen = {};

    proj.files.forEach(function (f) {
      if (f.skip || !f.text) return;
      var a = analysis.files[f.path];
      if (!a) return;

      var lang = f.lang;
      var lines = f.text.split('\n');

      /* Class/interface/module declarations become lifelines */
      var declPatterns = [
        /^\s*(?:export\s+)?(?:class|interface|struct|trait|protocol|impl)\s+(\w+)/,
        /^\s*(?:public\s+)?(?:class|interface)\s+(\w+)/,
        /^\s*class\s+(\w+)/,
        /^\s*struct\s+(\w+)/,
        /^\s*type\s+(\w+)\s+struct/,
        /^\s*module\s+(\w+)/,
        /^\s*namespace\s+(\w+)/,
        /^\s*service\s+(\w+)/,
        /^\s*actor\s+(\w+)/,
        /^\s*component\s+(\w+)/,
        /^\s*@(?:Component|Service|Controller|RestController|Repository|Entity)\s*(?:\([^)]*\))?\s*(?:export\s+)?class\s+(\w+)/
      ];

      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        for (var p = 0; p < declPatterns.length; p++) {
          var m = declPatterns[p].exec(line);
          if (m) {
            var name = m[1] || m[2];
            var key = f.path + '::' + name;
            if (!seen[key]) {
              seen[key] = true;
              lifelines.push({
                id: 'll-' + lifelines.length,
                name: name,
                type: classifyType(line, lang),
                file: f.path,
                line: i + 1,
                lang: lang,
                methods: []
              });
            }
            break;
          }
        }
      }

      /* Methods/functions inside classes become messages */
      if (a.functions) {
        a.functions.forEach(function (fn) {
          var owner = lifelines.find(function (ll) {
            return ll.file === f.path && fn.line >= ll.line &&
                   (ll.endLine || Infinity) > fn.line;
          });
          if (owner) {
            owner.methods.push({
              name: fn.name,
              line: fn.line,
              owner: owner.name,
              ownerId: owner.id
            });
          }
        });
      }
    });

    /* Add external actors for entry points */
    if (analysis.totals && analysis.totals.entryPoints) {
      analysis.totals.entryPoints.forEach(function (ep) {
        lifelines.unshift({
          id: 'll-ext-' + ep.path.replace(/[^a-z0-9]/gi, '-'),
          name: ep.path.split('/').pop().replace(/\.[^.]+$/, '') + ' (entry)',
          type: 'actor',
          file: ep.path,
          line: ep.line,
          lang: 'external',
          methods: [],
          isExternal: true
        });
      });
    }

    /* Cap lifelines for readability */
    return lifelines.slice(0, 20);
  }

  function classifyType(line, lang) {
    var l = line.toLowerCase();
    if (/@controller|@restcontroller|@getmapping|@postmapping/.test(l)) return 'controller';
    if (/@service|@injectable/.test(l)) return 'service';
    if (/@repository|@dao/.test(l)) return 'repository';
    if (/@entity|@table/.test(l)) return 'entity';
    if (/@component/.test(l)) return 'component';
    if (/\binterface\b/.test(l)) return 'interface';
    if (/\bactor\b/.test(l)) return 'actor';
    if (/\bservice\b/.test(l)) return 'service';
    return 'class';
  }

  /* ---------- message extraction ------------------------------------------ */

  function extractMessages(proj, analysis, lifelines) {
    var messages = [];
    var llMap = {};
    lifelines.forEach(function (ll) { llMap[ll.id] = ll; });

    proj.files.forEach(function (f) {
      if (f.skip || !f.text) return;
      var a = analysis.files[f.path];
      if (!a) return;

      var lines = f.text.split('\n');
      var inMethod = null;

      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        var trimmed = line.trim();

        /* Track current method context */
        var methodMatch = trimmed.match(/^(?:async\s+)?(?:function\s+(\w+)|(\w+)\s*\([^)]*\)\s*(?::\s*\w+)?\s*\{?)/);
        if (methodMatch) {
          var mName = methodMatch[1] || methodMatch[2];
          var owner = lifelines.find(function (ll) {
            return ll.file === f.path && i + 1 >= ll.line &&
                   (ll.endLine || Infinity) > i + 1;
          });
          if (owner) inMethod = { name: mName, owner: owner, line: i + 1 };
        }

        /* Call expressions */
        var callPatterns = [
          /* await foo.bar(...) */
          /await\s+(\w+(?:\.\w+)+)\s*\(/,
          /* foo.bar(...) */
          /(\w+(?:\.\w+)+)\s*\(/,
          /* this.method() */
          /this\.(\w+)\s*\(/,
          /* super.method() */
          /super\.(\w+)\s*\(/,
          /* emit/event */
          /(?:emit|dispatch|publish|send|post|notify)\s*\(\s*['"]([^'"]+)['"]/,
          /* callback */
          /(?:then|catch|finally)\s*\(\s*function\s*\(/,
          /=>\s*\{/,
          /\.\s*(?:then|catch|subscribe|on)\s*\(/
        ];

        for (var p = 0; p < callPatterns.length; p++) {
          var m = callPatterns[p].exec(trimmed);
          if (m) {
            var target = m[1];
            var isAsync = /await|then|catch|=>/.test(trimmed);
            var isEvent = /emit|dispatch|publish|send|post|notify/.test(trimmed);

            var sender = inMethod ? inMethod.owner : null;
            var receiver = findReceiver(target, lifelines, f.path);

            if (sender && receiver && sender.id !== receiver.id) {
              messages.push({
                id: 'msg-' + messages.length,
                sender: sender.id,
                receiver: receiver.id,
                label: isEvent ? '«signal» ' + target : target,
                line: i + 1,
                file: f.path,
                async: isAsync,
                event: isEvent,
                activation: !isEvent && !isAsync
              });
            }
            break;
          }
        }

        /* Return statements */
        if (/^\s*return\b/.test(trimmed) && inMethod) {
          var receiver = inMethod.owner;
          var sender = findCaller(lines, i, lifelines, f.path);
          if (sender && receiver && sender.id !== receiver.id) {
            messages.push({
              id: 'msg-' + messages.length,
              sender: sender.id,
              receiver: receiver.id,
              label: 'return',
              line: i + 1,
              file: f.path,
              async: false,
              event: false,
              return: true
            });
          }
        }
      }
    });

    return messages;
  }

  function findReceiver(target, lifelines, currentFile) {
    var parts = target.split('.');
    var base = parts[0];

    var ll = lifelines.find(function (l) {
      return l.name === base || l.name === target;
    });
    if (ll) return ll;

    var fileMatch = lifelines.find(function (l) {
      return l.file === currentFile && (l.name === base || l.name === target);
    });
    if (fileMatch) return fileMatch;

    return lifelines.find(function (l) { return l.type === 'service' || l.type === 'repository'; }) || lifelines[0];
  }

  function findCaller(lines, startIdx, lifelines, currentFile) {
    for (var i = startIdx - 1; i >= 0; i--) {
      var trimmed = lines[i].trim();
      var m = trimmed.match(/(\w+(?:\.\w+)+)\s*\(/);
      if (m) {
        var target = m[1];
        var sender = findReceiver(target, lifelines, currentFile);
        if (sender) return sender;
      }
    }
    return lifelines[0];
  }

  /* ---------- diagram model builder --------------------------------------- */

  FF.buildSequenceDiagram = function (proj, analysis) {
    var lifelines = findLifelines(proj, analysis);
    var messages = extractMessages(proj, analysis, lifelines);

    var llIndex = {};
    lifelines.forEach(function (ll, i) { llIndex[ll.id] = i; });

    return {
      lifelines: lifelines,
      messages: messages,
      llIndex: llIndex
    };
  };

  /* ---------- layout ------------------------------------------------------ */

  var LL_WIDTH = 140;
  var LL_GAP = 60;
  var MSG_V_GAP = 28;
  var ACT_WIDTH = 14;
  var TOP_MARGIN = 60;
  var LEFT_MARGIN = 80;

  FF.layoutSequence = function (model) {
    var lifelines = model.lifelines;
    var messages = model.messages;

    var llPos = {};
    var x = LEFT_MARGIN;
    lifelines.forEach(function (ll) {
      llPos[ll.id] = x;
      x += LL_WIDTH + LL_GAP;
    });

    var layout = {
      lifelines: lifelines.map(function (ll) {
        return {
          id: ll.id,
          name: ll.name,
          type: ll.type,
          x: llPos[ll.id],
          y: TOP_MARGIN,
          w: LL_WIDTH,
          h: 0,
          file: ll.file,
          line: ll.line,
          isExternal: ll.isExternal
        };
      }),
      messages: messages.map(function (msg, idx) {
        var sender = llPos[msg.sender];
        var receiver = llPos[msg.receiver];
        var y = TOP_MARGIN + 40 + idx * MSG_V_GAP;

        return {
          id: msg.id,
          sender: msg.sender,
          receiver: msg.receiver,
          label: msg.label,
          async: msg.async,
          event: msg.event,
          return: msg.return,
          activation: msg.activation,
          y: y,
          senderX: sender,
          receiverX: receiver,
          midX: (sender + receiver) / 2,
          line: msg.line,
          file: msg.file
        };
      }),
      width: x,
      height: TOP_MARGIN + 40 + messages.length * MSG_V_GAP + 60
    };

    layout.lifelines.forEach(function (ll) {
      ll.h = layout.height - TOP_MARGIN - 20;
    });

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

  FF.renderSequence = function (svg, lay, opts) {
    opts = opts || {};
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.dataset.w = lay.width;
    svg.dataset.h = lay.height;
    FF.syncViewBox(svg);

    var vp = el('g', null, 'ff-viewport');
    svg.appendChild(vp);

    var defs = el('defs');
    defs.appendChild(el('marker', { id: 'ff-seq-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, null, [el('path', { d: 'M0,0 L10,5 L0,10 z' }, 'ff-seq-arrowhead')]));
    defs.appendChild(el('marker', { id: 'ff-seq-return', viewBox: '0 0 10 10', refX: 1, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, null, [el('path', { d: 'M10,0 L0,5 L10,10 z' }, 'ff-seq-arrowhead')]));
    defs.appendChild(el('marker', { id: 'ff-seq-async', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, null, [el('path', { d: 'M0,3 L10,5 L0,7', fill: 'none', stroke: '#334155', 'stroke-width': '2' }, 'ff-seq-async-head')]));
    vp.appendChild(defs);

    /* Grid background */
    vp.appendChild(el('rect', { x: -5000, y: -5000, width: lay.width + 10000, height: lay.height + 10000, fill: 'url(#ff-seq-grid)' }, 'ff-grid-bg'));
    var gridDefs = el('defs');
    var pat = el('pattern', { id: 'ff-seq-grid', width: 20, height: 20, patternUnits: 'userSpaceOnUse' });
    pat.appendChild(el('path', { d: 'M 20 0 L 0 0 0 20' }, 'ff-seq-gridline'));
    gridDefs.appendChild(pat);
    vp.insertBefore(gridDefs, vp.firstChild);

    /* Lifelines */
    var llGroup = el('g', null, 'ff-seq-lifelines');
    lay.lifelines.forEach(function (ll) {
      var g = el('g', { 'data-id': ll.id }, 'ff-seq-ll' + (ll.isExternal ? ' is-external' : ''));
      var cx = f(ll.x + ll.w / 2);

      /* Header box */
      g.appendChild(el('rect', { x: f(ll.x), y: f(ll.y - 30), width: f(ll.w), height: 30, rx: 6, ry: 6 }, 'ff-seq-ll-head'));
      var txt = el('text', { x: f(cx), y: f(ll.y - 10), 'text-anchor': 'middle', 'dominant-baseline': 'middle' }, 'ff-seq-ll-name');
      txt.textContent = ll.name;
      g.appendChild(txt);

      /* Lifeline */
      var dash = ll.isExternal ? '8,4' : 'none';
      g.appendChild(el('line', { x1: f(cx), y1: f(ll.y), x2: f(cx), y2: f(ll.y + ll.h), 'stroke-dasharray': dash }, 'ff-seq-ll-line'));

      /* Type label */
      if (ll.type && ll.type !== 'class') {
        var typeTxt = el('text', { x: f(cx), y: f(ll.y + ll.h + 16), 'text-anchor': 'middle', 'font-size': '10px' }, 'ff-seq-ll-type');
        typeTxt.textContent = '«' + ll.type + '»';
        g.appendChild(typeTxt);
      }

      llGroup.appendChild(g);
    });
    vp.appendChild(llGroup);

    /* Messages */
    var msgGroup = el('g', null, 'ff-seq-messages');
    lay.messages.forEach(function (msg) {
      var g = el('g', { 'data-id': msg.id }, 'ff-seq-msg');
      var x1 = f(msg.senderX + LL_WIDTH / 2);
      var x2 = f(msg.receiverX + LL_WIDTH / 2);
      var y = f(msg.y);

      if (msg.return) {
        g.appendChild(el('path', { d: 'M' + x2 + ',' + y + ' L' + x1 + ',' + y, 'marker-end': 'url(#ff-seq-return)' }, 'ff-seq-return-line'));
      } else if (msg.async) {
        g.appendChild(el('path', { d: 'M' + x1 + ',' + y + ' L' + x2 + ',' + y, 'marker-end': 'url(#ff-seq-async)' }, 'ff-seq-async-line'));
      } else {
        g.appendChild(el('path', { d: 'M' + x1 + ',' + y + ' L' + x2 + ',' + y, 'marker-end': 'url(#ff-seq-arrow)' }, 'ff-seq-sync-line'));
      }

      /* Activation bars */
      if (msg.activation && !msg.return) {
        var actX = f(x1 + (x2 - x1) * 0.1);
        var actW = f(Math.abs(x2 - x1) * 0.8);
        g.appendChild(el('rect', { x: f(Math.min(x1, x2) + LL_WIDTH / 2 - ACT_WIDTH / 2), y: f(msg.y - 2), width: f(ACT_WIDTH), height: f(MSG_V_GAP * 0.6), rx: 2 }, 'ff-seq-activation'));
      }

      /* Label */
      if (msg.label) {
        var labelX = f((x1 + x2) / 2);
        var labelY = f(msg.y - 4);
        var t = el('text', { x: labelX, y: labelY, 'text-anchor': 'middle', 'font-size': '11px' }, 'ff-seq-msg-label');
        t.textContent = msg.label;
        g.appendChild(t);
      }

      msgGroup.appendChild(g);
    });
    vp.appendChild(msgGroup);

    return vp;
  };

  var EXPORT_CSS = [
    '.ff-seq-ll-head{fill:#eef4ff;stroke:#1e3a8a;stroke-width:1.5}',
    '.is-external .ff-seq-ll-head{fill:#fef3c7;stroke:#92400e;stroke-width:1.5;stroke-dasharray:8,4}',
    '.ff-seq-ll-name{font:600 12px sans-serif;fill:#1f2937}',
    '.ff-seq-ll-line{stroke:#334155;stroke-width:1.5}',
    '.ff-seq-ll-type{fill:#64748b;font-style:italic}',
    '.ff-seq-sync-line{fill:none;stroke:#1e3a8a;stroke-width:1.6}',
    '.ff-seq-async-line{fill:none;stroke:#64748b;stroke-width:1.4;stroke-dasharray:6,4}',
    '.ff-seq-return-line{fill:none;stroke:#92400e;stroke-width:1.4}',
    '.ff-seq-async-head{fill:none;stroke:#64748b;stroke-width:2}',
    '.ff-seq-activation{fill:#1e3a8a;stroke:none;opacity:0.15}',
    '.ff-seq-msg-label{font:500 10px sans-serif;fill:#334155}',
    '.ff-seq-gridline{stroke:#e2e8f0;stroke-width:0.5}'
  ].join('\n');

  FF.seqSvgString = function (svg) { return FF.flowSvgString(svg, EXPORT_CSS); };

})(window.FF = window.FF || {});