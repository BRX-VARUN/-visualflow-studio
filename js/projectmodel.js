/* ==========================================================================
   projectmodel.js — Unified ProjectModel and EvidenceGraph for VisualFlow Studio
   --------------------------------------------------------------------------
   The single source of truth connecting:
     * Architecture & Tech Stack detection
     * Multi-language Entry Points (Python, Node/TS, Java, Go, Rust, C/C++, PHP)
     * Entity-Relationship Model (tables, fields, keys, relationships)
     * Data Flow Diagrams (Level 0, 1, 2 processes, stores, entities, flows)
     * Flowchart Control Flows (Application, File, Function)
     * Source Code Evidence Graph (every node/edge linked to file & line quote)
     * Test / Demo data classification & isolation
     * Confidence scoring & verification metrics
   ========================================================================== */

(function (FF) {
  'use strict';

  /* ---------- Test & Demo Classification ---------------------------------- */

  var TEST_DIR_REGEX = /(?:^|\/)(?:tests?|specs?|__tests__|fixtures?|mocks?|dummies|dummy|demos?|examples?|samples?|test_data|testdata)(?:\/|$)/i;
  var TEST_FILE_REGEX = /(?:^|\/)(?:test_[^/]+|[^/]+_test\.[^/]+|[^/]+\.test\.[^/]+|[^/]+\.spec\.[^/]+|mock_[^/]+|demo_[^/]+)$/i;

  FF.isTestOrDemoPath = function (path) {
    if (!path) return false;
    var norm = String(path).replace(/\\/g, '/');
    return TEST_DIR_REGEX.test(norm) || TEST_FILE_REGEX.test(norm);
  };

  /* ---------- Source Code Snippet Extraction ------------------------------ */

  FF.getSnippet = function (proj, filePath, line, radius) {
    if (!proj || !filePath) return { snippet: '', startLine: 1, endLine: 1, targetLine: line || 1 };
    var f = proj.byPath && (proj.byPath[filePath] || proj.byPath[filePath.replace(/^[^/]+\//, '')]);
    if (!f && proj.files) {
      for (var k = 0; k < proj.files.length; k++) {
        if (proj.files[k].path === filePath || proj.files[k].name === filePath.split('/').pop()) {
          f = proj.files[k];
          break;
        }
      }
    }
    if (!f || !f.text) return { snippet: '', startLine: line || 1, endLine: line || 1, targetLine: line || 1 };

    var lines = f.text.split('\n');
    var target = Math.max(1, Math.min(line || 1, lines.length));
    var r = typeof radius === 'number' ? radius : 2;
    var start = Math.max(1, target - r);
    var end = Math.min(lines.length, target + r);

    var snippetLines = [];
    for (var i = start; i <= end; i++) {
      var raw = lines[i - 1];
      var prefix = (i === target) ? '> ' : '  ';
      var numStr = (i < 10 ? '   ' : i < 100 ? '  ' : i < 1000 ? ' ' : '') + i;
      snippetLines.push(prefix + numStr + ' | ' + raw);
    }

    return {
      snippet: snippetLines.join('\n'),
      rawTargetLine: lines[target - 1] || '',
      startLine: start,
      endLine: end,
      targetLine: target
    };
  };

  /* ---------- Evidence Graph ---------------------------------------------- */

  function EvidenceGraph() {
    this.nodes = {}; // elementId -> array of EvidenceReference
    this.edges = {}; // edgeKey -> array of EvidenceReference
    this.all = [];
  }

  EvidenceGraph.prototype.add = function (elementId, ref) {
    if (!ref && typeof elementId === 'object') {
      ref = elementId;
      elementId = ref.elementId;
    }
    if (!elementId || !ref) return ref;
    if (!this.nodes[elementId]) this.nodes[elementId] = [];
    
    var targetLine = ref.line || ref.targetLine || ref.startLine || 1;
    var evidenceObj = {
      id: 'ev-' + (this.all.length + 1),
      elementId: elementId,
      filePath: ref.filePath || '',
      line: targetLine,
      startLine: ref.startLine || targetLine,
      endLine: ref.endLine || targetLine,
      targetLine: targetLine,
      codeSnippet: ref.codeSnippet || '',
      reason: ref.reason || 'Source code detection',
      rule: ref.rule || 'explicit-syntax',
      confidence: ref.confidence || (ref.isInferred ? 'LOW' : 'HIGH'),
      isInferred: !!ref.isInferred
    };

    this.nodes[elementId].push(evidenceObj);
    this.all.push(evidenceObj);
    return evidenceObj;
  };

  EvidenceGraph.prototype.get = function (elementId) {
    return this.nodes[elementId] || [];
  };

  EvidenceGraph.prototype.getPrimary = function (elementId) {
    var list = this.nodes[elementId];
    if (!list || !list.length) return null;
    // Prefer HIGH confidence, non-inferred evidence
    for (var i = 0; i < list.length; i++) {
      if (list[i].confidence === 'HIGH' && !list[i].isInferred) return list[i];
    }
    return list[0];
  };

  EvidenceGraph.prototype.filterByConfidence = function (minConfidence) {
    var min = (minConfidence || 'LOW').toUpperCase();
    var ranks = { 'HIGH': 3, 'MEDIUM': 2, 'LOW': 1 };
    var minRank = ranks[min] || 1;
    return this.all.filter(function (ev) {
      var r = ranks[ev.confidence] || 1;
      return r >= minRank;
    });
  };

  FF.createEvidenceGraph = function () {
    return new EvidenceGraph();
  };

  /* ---------- Multi-Language Entry Point Detection ------------------------ */

  var ENTRY_PATTERNS = [
    // Python
    {
      lang: 'python',
      type: 'cli_main',
      regex: /if\s+__name__\s*==\s*['"]__main__['"]\s*:/,
      desc: 'Python CLI main execution block (`__main__`)',
      conf: 'HIGH'
    },
    {
      lang: 'python',
      type: 'wsgi',
      pathRegex: /(?:^|\/)(?:wsgi|asgi|manage|app|main|run)\.py$/i,
      regex: /(?:application\s*=|app\s*=\s*(?:Flask|FastAPI|Django|bottle|web\.Application)|execute_from_command_line)/,
      desc: 'Python WSGI/ASGI/Web application entry',
      conf: 'HIGH'
    },
    // Node / JS / TS
    {
      lang: 'javascript',
      type: 'server_listen',
      regex: /(?:\.listen\s*\(|http\.createServer|https\.createServer|fastify\s*\(|new\s+Koa\b)/,
      desc: 'Node.js / Express / Fastify server startup listening on port',
      conf: 'HIGH'
    },
    {
      lang: 'typescript',
      type: 'server_listen',
      regex: /(?:\.listen\s*\(|http\.createServer|https\.createServer|fastify\s*\(|new\s+Koa\b|NestFactory\.create)/,
      desc: 'TypeScript / Node.js / NestJS server startup listening on port',
      conf: 'HIGH'
    },
    // Java
    {
      lang: 'java',
      type: 'java_main',
      regex: /public\s+static\s+void\s+main\s*\(\s*String\s*\[\s*\]/,
      desc: 'Java static main entry point (`public static void main`)',
      conf: 'HIGH'
    },
    {
      lang: 'java',
      type: 'spring_boot',
      regex: /@SpringBootApplication\b/,
      desc: 'Spring Boot Application entry class',
      conf: 'HIGH'
    },
    // Go
    {
      lang: 'go',
      type: 'go_main',
      regex: /func\s+main\s*\(\s*\)/,
      desc: 'Go package main execution entry (`func main()`)',
      conf: 'HIGH'
    },
    // Rust
    {
      lang: 'rust',
      type: 'rust_main',
      regex: /fn\s+main\s*\(\s*\)/,
      desc: 'Rust binary crate entry (`fn main()`)',
      conf: 'HIGH'
    },
    // C / C++
    {
      lang: 'c',
      type: 'c_main',
      regex: /(?:int|void)\s+main\s*\([^)]*\)/,
      desc: 'C main entry point (`main()`)',
      conf: 'HIGH'
    },
    {
      lang: 'cpp',
      type: 'cpp_main',
      regex: /(?:int|void)\s+main\s*\([^)]*\)/,
      desc: 'C++ main entry point (`main()`)',
      conf: 'HIGH'
    },
    // C#
    {
      lang: 'csharp',
      type: 'csharp_main',
      regex: /static\s+(?:void|int|async\s+Task)\s+Main\s*\([^)]*\)/,
      desc: 'C# application main method (`Main()`)',
      conf: 'HIGH'
    },
    // PHP
    {
      lang: 'php',
      type: 'php_front',
      pathRegex: /(?:^|\/)(?:index|app|console)\.php$/i,
      desc: 'PHP Web front controller or CLI console entry',
      conf: 'HIGH'
    },
    // Web / HTML
    {
      lang: 'html',
      type: 'web_index',
      pathRegex: /(?:^|\/)index\.html$/i,
      desc: 'Web front-end entry HTML file',
      conf: 'HIGH'
    }
  ];

  FF.detectEntryPoints = function (proj) {
    if (!proj || !proj.files) return [];
    var entryPoints = [];
    var seenPaths = {};

    // 1. Check package.json for main, bin, or scripts.start
    var pkgJson = proj.byPath && proj.byPath['package.json'];
    if (pkgJson && pkgJson.text) {
      try {
        var parsedPkg = JSON.parse(pkgJson.text);
        if (parsedPkg.main && proj.byPath[parsedPkg.main]) {
          var targetPath = parsedPkg.main;
          var targetFile = proj.byPath[targetPath];
          var targetSnippet = (targetFile && targetFile.text) ? targetFile.text.split('\n')[0].trim() : targetPath;
          entryPoints.push({
            id: 'ep-pkg-main',
            path: targetPath,
            type: 'package_main',
            line: 1,
            snippet: targetSnippet,
            description: 'package.json "main" entry (' + targetPath + ')',
            confidence: 'HIGH',
            evidence: {
              filePath: targetPath,
              line: 1,
              targetLine: 1,
              codeSnippet: targetSnippet,
              reason: 'Entry point designated by package.json "main" (' + targetPath + ')',
              rule: 'npm-manifest-main',
              confidence: 'HIGH',
              isInferred: false
            }
          });
          seenPaths[targetPath] = true;
        }
        if (parsedPkg.bin) {
          var binPaths = typeof parsedPkg.bin === 'string' ? [parsedPkg.bin] : Object.values(parsedPkg.bin);
          binPaths.forEach(function (bp) {
            var cleanBp = String(bp).replace(/^\.\//, '');
            if (proj.byPath[cleanBp] && !seenPaths[cleanBp]) {
              var binFile = proj.byPath[cleanBp];
              var binSnippet = (binFile && binFile.text) ? binFile.text.split('\n')[0].trim() : cleanBp;
              entryPoints.push({
                id: 'ep-pkg-bin-' + cleanBp.replace(/[^a-zA-Z0-9]/g, '_'),
                path: cleanBp,
                type: 'package_bin',
                line: 1,
                snippet: binSnippet,
                description: 'package.json executable binary ("bin": ' + cleanBp + ')',
                confidence: 'HIGH',
                evidence: {
                  filePath: cleanBp,
                  line: 1,
                  targetLine: 1,
                  codeSnippet: binSnippet,
                  reason: 'Executable binary designated in package.json "bin" (' + cleanBp + ')',
                  rule: 'npm-manifest-bin',
                  confidence: 'HIGH',
                  isInferred: false
                }
              });
              seenPaths[cleanBp] = true;
            }
          });
        }
      } catch (e) {
        // invalid package.json ignored
      }
    }

    // 2. Scan files against entry patterns
    proj.files.forEach(function (f) {
      if (f.skip || !f.text) return;
      if (FF.isTestOrDemoPath(f.path)) return; // Exclude test runners from production entry points

      for (var i = 0; i < ENTRY_PATTERNS.length; i++) {
        var ep = ENTRY_PATTERNS[i];
        if (ep.lang && f.lang !== ep.lang) continue;
        if (ep.pathRegex && !ep.pathRegex.test(f.path)) continue;

        var line = 1;
        var hit = false;
        var quote = '';

        if (ep.regex) {
          var lines = f.text.split('\n');
          for (var ln = 0; ln < lines.length; ln++) {
            if (ep.regex.test(lines[ln])) {
              line = ln + 1;
              hit = true;
              quote = lines[ln].trim();
              break;
            }
          }
        } else if (ep.pathRegex) {
          hit = true;
          quote = f.path;
        }

        if (hit && !seenPaths[f.path + ':' + line]) {
          seenPaths[f.path + ':' + line] = true;
          entryPoints.push({
            id: 'ep-' + f.path.replace(/[^a-zA-Z0-9]/g, '_') + '-' + line,
            path: f.path,
            type: ep.type,
            line: line,
            snippet: quote,
            description: ep.desc + ' at ' + f.path + ':' + line,
            confidence: ep.conf,
            evidence: {
              filePath: f.path,
              line: line,
              targetLine: line,
              codeSnippet: quote,
              reason: ep.desc,
              rule: ep.type,
              confidence: ep.conf,
              isInferred: false
            }
          });
        }
      }
    });

    // Fallback: if no entry point detected, check root-level index.js / main.py / app.py
    if (!entryPoints.length) {
      var candidates = ['src/index.js', 'src/main.js', 'src/app.js', 'index.js', 'app.py', 'main.py', 'src/main.rs', 'cmd/main.go', 'src/App.tsx'];
      for (var c = 0; c < candidates.length; c++) {
        var cand = candidates[c];
        if (proj.byPath && proj.byPath[cand]) {
          entryPoints.push({
            id: 'ep-fallback-' + cand.replace(/[^a-zA-Z0-9]/g, '_'),
            path: cand,
            type: 'inferred_root',
            line: 1,
            snippet: cand,
            description: 'Common project convention entry file (' + cand + ')',
            confidence: 'MEDIUM',
            evidence: {
              filePath: cand,
              line: 1,
              targetLine: 1,
              codeSnippet: cand,
              reason: 'File exists at standard project root entry convention',
              rule: 'convention-fallback',
              confidence: 'MEDIUM',
              isInferred: true
            }
          });
          break;
        }
      }
    }

    return entryPoints;
  };

  /* ---------- Unified ProjectModel Builder -------------------------------- */

  FF.buildProjectModel = function (proj, analysis, stack, schema) {
    if (!proj) return null;
    if (proj.projectModel) return proj.projectModel;

    analysis = analysis || proj.analysis || (FF.analyzeProject ? FF.analyzeProject(proj) : null);
    stack = stack || (FF.detectStack ? FF.detectStack(proj) : null);
    schema = schema || (FF.extractSchema ? FF.extractSchema(proj) : null);

    var evGraph = new EvidenceGraph();
    var entryPoints = FF.detectEntryPoints(proj);

    // Register evidence for entry points
    entryPoints.forEach(function (ep) {
      var snip = FF.getSnippet(proj, ep.path, ep.line, 2);
      ep.snippet = snip.snippet;
      evGraph.add(ep.id, {
        filePath: ep.path,
        startLine: snip.startLine,
        endLine: snip.endLine,
        targetLine: ep.line,
        codeSnippet: snip.snippet,
        reason: ep.description,
        rule: ep.type,
        confidence: ep.confidence,
        isInferred: !!(ep.evidence && ep.evidence.isInferred)
      });
    });

    // 1. Entities and Attributes from Schema
    var entities = [];
    var relationships = [];
    var explicitEntityCount = 0;
    var inferredEntityCount = 0;

    if (schema && schema.entities) {
      schema.entities.forEach(function (e) {
        var eId = e.id || ('E_' + e.name);
        var isInf = !!e.weak || !!e.external;
        if (isInf) inferredEntityCount++; else explicitEntityCount++;

        var isTestDemo = Boolean(e.file && FF.isTestOrDemoPath(e.file));
        e.isTestOrDemo = isTestDemo;
        e.confidence = isInf ? 'LOW' : (e.source ? 'HIGH' : 'MEDIUM');

        var snip = FF.getSnippet(proj, e.file, e.line, 2);
        var ev = evGraph.add(eId, {
          filePath: e.file,
          startLine: snip.startLine,
          endLine: snip.endLine,
          targetLine: e.line,
          codeSnippet: snip.snippet,
          reason: (e.kind === 'table' ? 'Declared database table' : 'Declared code type model') + ' `' + e.name + '`',
          rule: e.source || schema.mode || 'schema-declaration',
          confidence: e.confidence,
          isInferred: isInf
        });
        e.evidenceRef = ev;

        // Attributes
        if (e.attrs) {
          e.attrs.forEach(function (a) {
            var aId = eId + '.' + a.name;
            var aSnip = FF.getSnippet(proj, a.file || e.file, a.line || e.line, 1);
            var aEv = evGraph.add(aId, {
              filePath: a.file || e.file,
              startLine: aSnip.startLine,
              endLine: aSnip.endLine,
              targetLine: a.line || e.line,
              codeSnippet: aSnip.snippet,
              reason: 'Column/field `' + a.name + '` on `' + e.name + '`' + (a.pk ? ' (PRIMARY KEY)' : '') + (a.fk ? ' (REFERENCES ' + a.fk + ')' : ''),
              rule: a.pk ? 'primary-key' : a.fk ? 'foreign-key' : 'column-declaration',
              confidence: a.pk || a.fk ? 'HIGH' : 'MEDIUM',
              isInferred: false
            });
            a.evidenceRef = aEv;
          });
        }

        entities.push(e);
      });

      // Relationships
      if (schema.rels) {
        schema.rels.forEach(function (r, idx) {
          var rId = 'rel-' + (idx + 1) + '-' + (r.from ? r.from.name : '') + '-' + (r.to ? r.to.name : '');
          var rSnip = FF.getSnippet(proj, r.file, r.line, 2);
          var rEv = evGraph.add(rId, {
            filePath: r.file,
            startLine: rSnip.startLine,
            endLine: rSnip.endLine,
            targetLine: r.line,
            codeSnippet: rSnip.snippet,
            reason: 'Relationship ' + (r.from ? r.from.name : '') + ' -> ' + (r.to ? r.to.name : '') + ' (' + r.kind + ')' + (r.via ? ' via ' + r.via : ''),
            rule: r.inferred ? 'inferred-association' : 'foreign-key-constraint',
            confidence: r.inferred ? 'LOW' : 'HIGH',
            isInferred: !!r.inferred
          });
          r.evidenceRef = rEv;
          relationships.push(r);
        });
      }
    }

    // 2. DFD Elements from Analysis & DFD Engine
    var processes = [];
    var dataStores = [];
    var externalEntities = [];
    var dataFlows = [];

    var dfd0 = FF.buildDFD ? FF.buildDFD(proj, analysis, 0) : null;
    var dfd1 = FF.buildDFD ? FF.buildDFD(proj, analysis, 1) : null;

    if (dfd1 && dfd1.nodes) {
      dfd1.nodes.forEach(function (n) {
        var nFile = (n.files && n.files[0]) || '';
        var nSnip = FF.getSnippet(proj, nFile, 1, 2);
        var nEv = evGraph.add(n.id, {
          filePath: nFile,
          startLine: 1,
          endLine: nSnip.endLine,
          targetLine: 1,
          codeSnippet: nSnip.snippet,
          reason: 'DFD ' + n.kind + ' ' + (n.num ? '[' + n.num + '] ' : '') + n.label,
          rule: 'dfd-' + n.kind,
          confidence: n.files && n.files.length ? 'HIGH' : 'MEDIUM',
          isInferred: !n.files || !n.files.length
        });
        n.evidenceRef = nEv;

        if (n.kind === 'process') processes.push(n);
        else if (n.kind === 'store') dataStores.push(n);
        else if (n.kind === 'actor') externalEntities.push(n);
      });

      if (dfd1.flows) {
        dfd1.flows.forEach(function (fl, fIdx) {
          var flId = 'flow-1-' + (fIdx + 1);
          var flEv = evGraph.add(flId, {
            filePath: '',
            startLine: 1,
            endLine: 1,
            targetLine: 1,
            codeSnippet: '',
            reason: 'Data flow `' + fl.label + '` from ' + fl.from + ' to ' + fl.to,
            rule: 'dfd-flow',
            confidence: 'HIGH',
            isInferred: false
          });
          fl.evidenceRef = flEv;
          dataFlows.push(fl);
        });
      }
    }

    // Calculate file counts
    var totalFiles = proj.files ? proj.files.length : 0;
    var codeFiles = 0;
    var testFiles = 0;
    (proj.files || []).forEach(function (f) {
      if (FF.isTestOrDemoPath(f.path)) testFiles++;
      else if (!f.skip && f.text) codeFiles++;
    });

    // Confidence Calculation
    var hasDbSchema = schema && schema.mode === 'database' && entities.length > 0;
    var hasCodeModel = schema && schema.mode === 'code-model' && entities.length > 0;
    var erConf = hasDbSchema ? 'HIGH' : hasCodeModel ? 'MEDIUM' : 'NONE';

    var dfdConf = (processes.length > 0 && dataFlows.length > 0) ? 'HIGH' : (processes.length > 0 ? 'MEDIUM' : 'LOW');
    var flowConf = entryPoints.length > 0 ? 'HIGH' : 'MEDIUM';

    var totalElements = entities.length + relationships.length + processes.length + dataFlows.length;
    var totalInferred = inferredEntityCount;
    relationships.forEach(function (r) { if (r.inferred) totalInferred++; });

    var score = 85;
    if (!hasDbSchema) score -= 15;
    if (totalInferred > 0 && totalElements > 0) {
      score -= Math.min(25, Math.round((totalInferred / totalElements) * 30));
    }
    score = Math.max(20, Math.min(100, score));

    var overallConf = score >= 75 ? 'HIGH' : score >= 50 ? 'MEDIUM' : 'LOW';

    var model = {
      id: 'pm-' + Date.now(),
      name: proj.name || 'Project',
      timestamp: Date.now(),
      stack: stack,
      files: proj.files,
      byPath: proj.byPath,
      entryPoints: entryPoints,
      entities: entities,
      relationships: relationships,
      processes: processes,
      dataStores: dataStores,
      externalEntities: externalEntities,
      dataFlows: dataFlows,
      evidenceGraph: evGraph,
      dfd0: dfd0,
      dfd1: dfd1,
      confidence: {
        overall: overallConf,
        score: score,
        erConfidence: erConf,
        dfdConfidence: dfdConf,
        flowchartConfidence: flowConf,
        inferredCount: totalInferred,
        explicitCount: Math.max(0, totalElements - totalInferred)
      },
      metrics: {
        totalFiles: totalFiles,
        codeFiles: codeFiles,
        testFiles: testFiles,
        entityCount: entities.length,
        relationshipCount: relationships.length,
        processCount: processes.length,
        dataStoreCount: dataStores.length,
        flowCount: dataFlows.length,
        entryPointCount: entryPoints.length
      }
    };

    proj.projectModel = model;
    return model;
  };

})(window.FF = window.FF || {});
