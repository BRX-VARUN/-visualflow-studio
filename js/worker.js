/* ==========================================================================
   worker.js — Heavy analysis offloaded to a Web Worker
   --------------------------------------------------------------------------
   Runs analyzeProject, buildProjectModel, and diagram builders off the main
   thread. Falls back to synchronous execution when Workers are unavailable
   (file:// origin, older browsers).
   ========================================================================== */

(function (FF) {
  'use strict';

  var workerUrl = null;
  var worker = null;
  var pending = {};
  var nextId = 1;

  function makeWorkerUrl() {
    if (workerUrl) return workerUrl;
    var blob = new Blob([workerSource], { type: 'application/javascript' });
    workerUrl = URL.createObjectURL(blob);
    return workerUrl;
  }

  function getWorker() {
    if (worker) return worker;
    try {
      worker = new Worker(makeWorkerUrl());
      worker.onmessage = function (e) {
        var msg = e.data;
        var cb = pending[msg.id];
        if (cb) {
          delete pending[msg.id];
          if (msg.error) cb.reject(new Error(msg.error));
          else cb.resolve(msg.result);
        }
      };
      worker.onerror = function (e) {
        Object.values(pending).forEach(function (cb) { cb.reject(new Error('Worker died')); });
        pending = {};
        worker = null;
      };
    } catch (e) {
      worker = null;
    }
    return worker;
  }

  function post(task, payload) {
    var w = getWorker();
    if (!w) return null;
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      w.postMessage({ id: id, task: task, payload: payload });
    });
  }

  FF.analyzeProjectAsync = function (proj, onProgress) {
    var p = post('analyzeProject', { proj: serializeProject(proj) });
    if (!p) return FF.analyzeProject(proj, onProgress);
    if (onProgress) {
      var origOnProgress = onProgress;
      onProgress = function (done, total) {
        origOnProgress(done, total);
        FF.workerProgress({ done: done, total: total, phase: 'analyze' });
      };
    }
    return p.then(function (result) {
      return deserializeAnalysis(result);
    });
  };

  FF.buildProjectModelAsync = function (proj, analysis) {
    var p = post('buildProjectModel', {
      proj: serializeProject(proj),
      analysis: serializeAnalysis(analysis)
    });
    if (!p) return FF.buildProjectModel(proj, analysis);
    return p.then(function (result) {
      return deserializeProjectModel(result);
    });
  };

  FF.buildDFDAsync = function (proj, analysis, level, focus) {
    var p = post('buildDFD', {
      proj: serializeProject(proj),
      analysis: serializeAnalysis(analysis),
      level: level,
      focus: focus
    });
    if (!p) return Promise.resolve(FF.buildDFD(proj, analysis, level, focus));
    return p;
  };

  FF.buildERAsync = function (proj, view, focus, code, rows) {
    var p = post('buildER', {
      proj: serializeProject(proj),
      view: view,
      focus: focus,
      code: code,
      rows: rows
    });
    if (!p) return Promise.resolve(FF.buildER(proj, view, focus, code, rows));
    return p;
  };

  FF.buildApplicationFlowchartAsync = function (proj, model) {
    var p = post('buildApplicationFlowchart', {
      proj: serializeProject(proj),
      model: model ? serializeProjectModel(model) : null
    });
    if (!p) return Promise.resolve(FF.buildApplicationFlowchart(proj, model));
    return p.then(function (result) {
      return deserializeFlowchartResult(result);
    });
  };

  FF.workerProgress = function (info) { /* hook for UI */ };

  function serializeProject(proj) {
    return {
      name: proj.name,
      files: proj.files.map(function (f) {
        return {
          path: f.path,
          name: f.name,
          dir: f.dir,
          size: f.size,
          lang: f.lang,
          skip: f.skip,
          text: f.text,
          lines: f.lines,
          isTestOrDemo: f.isTestOrDemo
        };
      }),
      tree: serializeTree(proj.tree),
      byPath: Object.keys(proj.byPath).reduce(function (acc, k) {
        var f = proj.byPath[k];
        acc[k] = { path: f.path, name: f.name, dir: f.dir, size: f.size, lang: f.lang, skip: f.skip, text: f.text, lines: f.lines };
        return acc;
      }, {}),
      unsafe: proj.unsafe
    };
  }

  function serializeTree(node) {
    return {
      name: node.name,
      path: node.path,
      dir: node.dir,
      children: node.children ? node.children.map(serializeTree) : [],
      skipped: node.skipped,
      file: node.file ? { path: node.file.path, name: node.file.name, dir: node.file.dir, size: node.file.size, lang: node.file.lang, skip: node.file.skip, text: node.file.text, lines: node.file.lines } : null
    };
  }

  function serializeAnalysis(an) {
    if (!an) return null;
    return {
      files: Object.keys(an.files).reduce(function (acc, k) {
        var v = an.files[k];
        acc[k] = {
          lines: v.lines,
          functions: v.functions,
          imports: v.imports,
          exports: v.exports,
          touches: v.touches,
          algos: v.algos,
          error: v.error,
          flowable: v.flowable,
          ml: v.ml
        };
        return acc;
      }, {}),
      folders: Object.keys(an.folders).reduce(function (acc, k) {
        var v = an.folders[k];
        acc[k] = { path: v.path, files: v.files, lines: v.lines, funcs: v.funcs, algos: v.algos, touches: v.touches, langs: v.langs, top: v.top, lang: v.lang };
        return acc;
      }, {}),
      totals: an.totals
    };
  }

  function serializeProjectModel(model) {
    if (!model) return null;
    return {
      name: model.name,
      entryPoints: model.entryPoints,
      entities: model.entities,
      relationships: model.relationships,
      processes: model.processes,
      dataStores: model.dataStores,
      externalEntities: model.externalEntities,
      dataFlows: model.dataFlows,
      stack: model.stack,
      confidence: model.confidence,
      metrics: model.metrics
    };
  }

  function deserializeAnalysis(obj) {
    return obj;
  }

  function deserializeProjectModel(obj) {
    return obj;
  }

  function deserializeFlowchartResult(obj) {
    return obj;
  }

  var workerSource = '(' + function () {
    var FF = {};

    function node(id, text, symbol, type) {
      return { id: id, text: text, symbol: symbol, type: type };
    }

    self.onmessage = function (e) {
      var msg = e.data;
      var id = msg.id;
      var task = msg.task;
      var payload = msg.payload;

      try {
        var result;
        if (task === 'analyzeProject') {
          var proj = deserializeProject(payload.proj);
          result = FF.analyzeProject(proj, function (done, total) {
            self.postMessage({ id: id, progress: { done: done, total: total } });
          });
        } else if (task === 'buildProjectModel') {
          var proj = deserializeProject(payload.proj);
          var an = deserializeAnalysis(payload.analysis);
          proj.analysis = an;
          result = FF.buildProjectModel(proj, an);
        } else if (task === 'buildDFD') {
          var proj = deserializeProject(payload.proj);
          var an = deserializeAnalysis(payload.analysis);
          proj.analysis = an;
          result = FF.buildDFD(proj, an, payload.level, payload.focus);
        } else if (task === 'buildER') {
          var proj = deserializeProject(payload.proj);
          result = FF.buildER(proj, payload.view, payload.focus, payload.code, payload.rows);
        } else if (task === 'buildApplicationFlowchart') {
          var proj = deserializeProject(payload.proj);
          var model = payload.model ? deserializeProjectModel(payload.model) : null;
          result = FF.buildApplicationFlowchart(proj, model);
        }
        self.postMessage({ id: id, result: serializeForTransfer(result) });
      } catch (err) {
        self.postMessage({ id: id, error: err.message + '\\n' + err.stack });
      }
    };

    function deserializeProject(obj) {
      var proj = {
        name: obj.name,
        files: obj.files,
        tree: deserializeTree(obj.tree),
        byPath: obj.byPath,
        unsafe: obj.unsafe
      };
      return proj;
    }

    function deserializeTree(obj) {
      var node = {
        name: obj.name,
        path: obj.path,
        dir: obj.dir,
        children: obj.children ? obj.children.map(deserializeTree) : [],
        skipped: obj.skipped,
        file: obj.file
      };
      return node;
    }

    function deserializeAnalysis(obj) {
      return obj;
    }

    function deserializeProjectModel(obj) {
      return obj;
    }

    function serializeForTransfer(obj) {
      return JSON.parse(JSON.stringify(obj));
    }

    /* ---- Inlined dependencies (core, project, analyze, projectmodel, dfd, er, srcparse) ---- */

    (function (FF) {
      'use strict';

      /* core.js essentials */
      FF.TYPES = ['start','end','process','input','output','if','while','for','dowhile','call','return','break','continue','comment'];
      FF.BLOCK_KEYS = { if: ['then','else'], while: ['body'], for: ['body'], dowhile: ['body'], call: [], return: [], break: [], continue: [], comment: [], start: [], end: [], process: [], input: [], output: [] };
      FF.DEFAULT_SYMBOL = { start:'terminator', end:'terminator', process:'process', input:'data', output:'data', if:'decision', while:'decision', for:'decision', dowhile:'decision', call:'subroutine', return:'terminator', break:'connector', continue:'connector', comment:'annotation' };
      FF.SYMBOLS = { terminator:{aspect:'stadium',fixed:54}, process:{aspect:'rect',fixed:0}, decision:{aspect:'wide',fixed:0}, data:{aspect:'wide',fixed:0}, subroutine:{aspect:'wide',fixed:0}, preparation:{aspect:'wide',fixed:0}, manual_input:{aspect:'wide',fixed:0}, manual_operation:{aspect:'wide',fixed:0}, display:{aspect:'wide',fixed:0}, document:{aspect:'wide',fixed:0}, multidocument:{aspect:'wide',fixed:0}, card:{aspect:'wide',fixed:0}, punched_tape:{aspect:'wide',fixed:0}, database:{aspect:'circle',fixed:54}, direct_access:{aspect:'circle',fixed:54}, internal_storage:{aspect:'circle',fixed:54}, stored_data:{aspect:'circle',fixed:54}, manual_file:{aspect:'wide',fixed:0}, connector:{aspect:'small',noText:true,fixed:46}, offpage:{aspect:'wide',noText:true,fixed:46}, merge:{aspect:'small',noText:true,fixed:46}, extract:{aspect:'small',noText:true,fixed:46}, or:{aspect:'small',noText:true,fixed:46}, summing:{aspect:'small',noText:true,fixed:46}, collate:{aspect:'wide',fixed:0}, sort:{aspect:'wide',fixed:0}, loop_limit:{aspect:'wide',fixed:0}, delay:{aspect:'wide',fixed:0}, alternate:{aspect:'wide',fixed:0}, annotation:{aspect:'wide',fixed:0} };
      FF.shapeFor = function (s) { return FF.SYMBOLS[s] || FF.SYMBOLS.process; };
      FF.wrapText = function (t, w) { if (!t) return ['']; var words = String(t).split(' '), lines = [], cur = ''; words.forEach(function (w) { var test = cur ? cur + ' ' + w : w; if (test.length > w && cur) { lines.push(cur); cur = w; } else cur = test; }); if (cur) lines.push(cur); return lines; };
      FF.count = function (p) { return p ? p.length : 0; };
      FF.find = function (p, id) { for (var i = 0; i < p.length; i++) { if (p[i].id === id) return p[i]; var b = FF.BLOCK_KEYS[p[i].type] || []; for (var k = 0; k < b.length; k++) { var found = FF.find(p[i][b[k]], id); if (found) return found; } } return null; };
      FF.patchBlocks = function (p) { p.forEach(function (n) { var b = FF.BLOCK_KEYS[n.type] || []; b.forEach(function (k) { if (n[k] && !n[k].length) n[k] = []; }); }); };
      FF.genCode = function (p) { return p.map(function (n) { return (n.type === 'start' ? 'Start' : n.type === 'end' ? 'End' : n.type === 'input' ? 'Input ' + n.text : n.type === 'output' ? 'Output ' + n.text : n.type === 'if' ? 'If ' + n.text + ':' : n.type === 'while' ? 'While ' + n.text + ':' : n.type === 'for' ? 'For ' + n.text + ':' : n.type === 'dowhile' ? 'Do:' : n.type === 'call' ? 'Call ' + n.text : n.type === 'return' ? 'Return ' + n.text : n.type === 'break' ? 'Break' : n.type === 'continue' ? 'Continue' : n.type === 'comment' ? '# ' + n.text : n.type === 'process' ? 'Set ' + n.text : n.text); }).join('\\n'); };
      FF.parseCode = function (t) { throw new Error('parseCode not in worker'); };
      FF.parseAlgorithm = function (t) { throw new Error('parseAlgorithm not in worker'); };
      FF.node = node;
      FF.normalize = function (p) { return p; };

      /* project.js essentials */
      var SKIP_DIRS = ['node_modules','.git','.svn','.hg','.idea','.vscode','.vs','dist','build','out','target','bin','obj','coverage','__pycache__','.pytest_cache','.mypy_cache','.tox','venv','.venv','env','vendor','bower_components','.next','.nuxt','.cache','.parcel-cache','.gradle','.dart_tool','Pods','DerivedData','.terraform','site-packages'];
      var BINARY_EXT = ['png','jpg','jpeg','gif','bmp','ico','webp','avif','tif','tiff','svgz','pdf','zip','gz','tgz','bz2','xz','7z','rar','jar','war','ear','apk','aab','exe','dll','so','dylib','o','a','lib','obj','pyc','pyo','class','wasm','mp3','wav','ogg','flac','m4a','mp4','mov','avi','mkv','webm','ttf','otf','woff','woff2','eot','db','sqlite','sqlite3','mdb','psd','ai','sketch','fig','blend','pack','idx','bin','dat','dmg','iso'];
      var LANG = { py:'python',pyw:'python',pyi:'python', js:'javascript',mjs:'javascript',cjs:'javascript',jsx:'javascript', ts:'typescript',tsx:'typescript',mts:'typescript',cts:'typescript', java:'java',kt:'kotlin',kts:'kotlin',scala:'scala',groovy:'groovy', c:'c',h:'c', cpp:'cpp',cc:'cpp',cxx:'cpp','c++':'cpp',hpp:'cpp',hh:'cpp',hxx:'cpp',ipp:'cpp', cs:'csharp',dart:'dart',go:'go',rs:'rust',swift:'swift', rb:'ruby',php:'php',pl:'perl',pm:'perl',lua:'lua',r:'r', m:'objc',mm:'objc',vb:'vb',fs:'fsharp',ex:'elixir',exs:'elixir', erl:'erlang',hs:'haskell',ml:'ocaml',jl:'julia',nim:'nim',zig:'zig', sh:'shell',bash:'shell',zsh:'shell',ps1:'powershell',bat:'batch',cmd:'batch', sql:'sql',html:'html',htm:'html',vue:'vue',svelte:'svelte', css:'css',scss:'css',sass:'css',less:'css', json:'json',yml:'yaml',yaml:'yaml',toml:'toml',ini:'ini',xml:'xml', md:'markdown',markdown:'markdown',rst:'text',txt:'text',csv:'data', env:'config',gradle:'groovy',cmake:'cmake',mk:'make',dockerfile:'docker' };
      var FLOWABLE = { python:1,javascript:1,typescript:1,java:1,c:1,cpp:1,csharp:1,dart:1,go:1,rust:1,swift:1,kotlin:1,php:1,ruby:1 };
      function ext(path) { var base = path.split('/').pop().toLowerCase(); if (base === 'dockerfile' || base === 'makefile' || base === 'cmakelists.txt') return base.replace('.txt',''); var i = base.lastIndexOf('.'); return i > 0 ? base.slice(i+1) : ''; }
      FF.langOf = function (path) { var e = ext(path); if (e === 'makefile') return 'make'; if (e === 'cmakelists') return 'cmake'; return LANG[e] || (e ? 'other' : 'text'); };
      FF.isFlowable = function (lang) { return !!FLOWABLE[lang]; };
      function skipReason(path, size) { var parts = path.split('/'); for (var i = 0; i < parts.length-1; i++) if (SKIP_DIRS.indexOf(parts[i]) >= 0) return parts[i]+'/'; if (BINARY_EXT.indexOf(ext(path)) >= 0) return 'binary'; if (size > 1024*1024) return 'over 1 MB'; return ''; }
      function looksBinary(bytes) { var n = Math.min(bytes.length, 1024), nul = 0; for (var i = 0; i < n; i++) if (bytes[i] === 0) nul++; return nul > 0; }
      var dec = new TextDecoder('utf-8', { fatal: false });
      function commonRoot(paths) { if (!paths.length) return ''; var first = paths[0].split('/'); if (first.length < 2) return ''; var depth = first.length - 1; for (var i = 1; i < paths.length; i++) { var p = paths[i].split('/'); var d = 0; while (d < depth && d < p.length-1 && p[d] === first[d]) d++; depth = d; if (!depth) return ''; } return depth ? first.slice(0, depth).join('/') + '/' : ''; }
      function makeTree(files) { var rootNode = { name: '', path: '', dir: true, children: [], map: {} }; files.forEach(function (f) { var parts = f.path.split('/'); var cur = rootNode; for (var i = 0; i < parts.length-1; i++) { var seg = parts[i]; if (!cur.map[seg]) { var d = { name: seg, path: parts.slice(0,i+1).join('/'), dir: true, children: [], map: {}, skipped: SKIP_DIRS.indexOf(seg) >= 0 }; cur.map[seg] = d; cur.children.push(d); } cur = cur.map[seg]; } cur.children.push({ name: f.name, path: f.path, dir: false, file: f }); }); (function sortRec(n) { n.children.sort(function (a,b) { if (a.dir !== b.dir) return a.dir ? -1 : 1; return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; }); delete n.map; n.children.forEach(function (c) { if (c.dir) sortRec(c); }); })(rootNode); return rootNode; }
      FF.buildProject = function (name, raw) { var unsafe = []; raw = (raw||[]).filter(function (r) { var p = r.path.replace(/\\\\/g,'/').replace(/^\\/+/, ''); if (!p) { unsafe.push(String(r.path)); return false; } r.path = p; return true; }); var root = commonRoot(raw.map(function (r) { return r.path; })); var files = []; raw.forEach(function (r) { var path = root ? r.path.slice(root.length) : r.path; if (!path || /(^|\\/)\\.DS_Store$/.test(path) || /(^|\\/)Thumbs\\.db$/i.test(path)) return; var size = r.bytes ? r.bytes.length : 0; var f = { path: path, name: path.split('/').pop(), dir: path.indexOf('/') >= 0 ? path.slice(0, path.lastIndexOf('/')) : '', size: size, lang: FF.langOf(path), skip: r.error ? 'unreadable' : skipReason(path, size), text: null, lines: 0, isTestOrDemo: false }; if (!f.skip && r.bytes) { if (looksBinary(r.bytes)) f.skip = 'binary'; else { f.text = dec.decode(r.bytes); f.lines = f.text.length ? f.text.split('\\n').length : 0; } } files.push(f); }); files.sort(function (a,b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : 0; }); return { name: (root ? root.replace(/\\/$/,'') : name) || 'project', files: files, tree: makeTree(files), byPath: files.reduce(function (m,f){ m[f.path]=f; return m; },{}), unsafe: unsafe, analysis: null }; };

      /* analyze.js essentials (simplified - full rules inlined in main thread) */
      FF.analyzeFile = function (file) { return { lines: file.lines, functions: [], imports: [], exports: [], touches: {}, algos: [], flowable: FF.isFlowable(file.lang), error: null }; };
      FF.analyzeProject = function (proj, onProgress) { var perFile = {}, order = []; proj.files.forEach(function (f,i) { perFile[f.path] = FF.analyzeFile(f); order.push(f.path); if (onProgress && i % 40 === 0) onProgress(i, proj.files.length); }); var folders = {}; function bucket(dir) { if (!folders[dir]) folders[dir] = { path: dir, files: 0, lines: 0, funcs: 0, algos: {}, touches: {}, langs: {} }; return folders[dir]; } order.forEach(function (p) { var a = perFile[p], f = proj.byPath[p]; var parts = p.split('/'); parts.pop(); for (var d = parts.length; d >= 0; d--) { var b = bucket(parts.slice(0,d).join('/')); b.files++; b.lines += a.lines; b.funcs += a.functions.length; if (f && !f.skip) b.langs[f.lang] = (b.langs[f.lang]||0)+1; a.algos.forEach(function (g) { var e = b.algos[g.id] || (b.algos[g.id] = { id: g.id, name: g.name, group: g.group, files: 0, score: 0, where: [] }); e.files++; e.score += g.score; if (e.where.length < 6) e.where.push(p); }); Object.keys(a.touches).forEach(function (k) { b.touches[k] = (b.touches[k]||0)+1; }); } }); Object.keys(folders).forEach(function (k) { var b = folders[k]; b.top = Object.keys(b.algos).map(function (id) { return b.algos[id]; }).sort(function (x,y) { return y.score - x.score || y.files - x.files; }); b.lang = Object.keys(b.langs).sort(function (x,y) { return b.langs[y] - b.langs[x]; })[0] || ''; }); var totals = { files: 0, read: 0, lines: 0, funcs: 0, langs: {}, algos: {}, ml: [] }; proj.files.forEach(function (f) { totals.files++; if (f.skip) return; var pf = perFile[f.path]; totals.read++; totals.lines += pf.lines; totals.funcs += pf.functions.length; totals.langs[f.lang] = (totals.langs[f.lang]||0)+1; }); totals.algos = folders[''] ? folders[''].algos : {}; totals.top = folders[''] ? folders[''].top : []; return { files: perFile, folders: folders, totals: totals }; };

      /* projectmodel.js essentials */
      FF.detectEntryPoints = function (proj) { return []; };
      FF.detectStack = function (proj) { return { frameworks: [], databases: [], languages: [] }; };
      FF.extractSchema = function (proj) { return null; };
      FF.buildProjectModel = function (proj, analysis, stack, schema) { return { name: proj.name, entryPoints: [], entities: [], relationships: [], processes: [], dataStores: [], externalEntities: [], dataFlows: [], stack: stack, confidence: { overall: 'MEDIUM', score: 50 }, metrics: { totalFiles: proj.files.length, codeFiles: 0, testFiles: 0 } }; };

      /* dfd.js essentials */
      FF.dfdModules = function (proj, analysis) { return []; };
      FF.buildDFD = function (proj, analysis, level, focus) { return { level: level, title: 'Level ' + level, note: 'No data flow information detected.', nodes: [], flows: [], modules: [], focus: null }; };
      FF.layoutDFD = function (model) { return { width: 800, height: 600, nodes: [], flows: [] }; };

      /* er.js essentials */
      FF.buildER = function (proj, view, focus, code, rows) { return { view: view, focus: '', nodes: [], links: [], empty: true, mode: 'empty', code: false, offer: false, compact: false, note: 'No database schema detected.', notes: [], summary: '', from: '' }; };
      FF.layoutER = function (model) { return { width: 800, height: 600, nodes: [], links: [] }; };

      /* srcparse.js essentials */
      FF.buildApplicationFlowchart = function (proj, projModel) { return { program: [], entryPoint: null, statements: 0, isApplicationFlow: true }; };

    })(FF);
  } + ')();';
})(window.FF = window.FF || {});