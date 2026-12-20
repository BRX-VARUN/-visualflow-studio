/* ==========================================================================
   project.js — an uploaded folder or zip, turned into a browsable tree
   --------------------------------------------------------------------------
   Everything here is local: files are read with FileReader / ArrayBuffer and
   never leave the page. There is no upload endpoint, by design.

   Two things matter for the rest of the feature:
     * `files` is a flat list, each with .path, .text (or null), .lang, .skip
     * `tree` is the same list as nested {name, dir, children[]} for the
       explorer, so drawing never has to re-derive structure.
   ========================================================================== */

(function (FF) {
  'use strict';

  /* Directories that are someone else's code, build output, or a VCS store.
     Listed in the tree but never read or analysed — a node_modules with 40k
     files would otherwise dominate every count and every diagram. */
  var SKIP_DIRS = [
    'node_modules', '.git', '.svn', '.hg', '.idea', '.vscode', '.vs',
    'dist', 'build', 'out', 'target', 'bin', 'obj', 'coverage',
    '__pycache__', '.pytest_cache', '.mypy_cache', '.tox',
    'venv', '.venv', 'env', 'vendor', 'bower_components',
    '.next', '.nuxt', '.cache', '.parcel-cache', '.gradle', '.dart_tool',
    'Pods', 'DerivedData', '.terraform', 'site-packages'
  ];

  var BINARY_EXT = [
    'png','jpg','jpeg','gif','bmp','ico','webp','avif','tif','tiff','svgz',
    'pdf','zip','gz','tgz','bz2','xz','7z','rar','jar','war','ear','apk','aab',
    'exe','dll','so','dylib','o','a','lib','obj','pyc','pyo','class','wasm',
    'mp3','wav','ogg','flac','m4a','mp4','mov','avi','mkv','webm',
    'ttf','otf','woff','woff2','eot','db','sqlite','sqlite3','mdb',
    'psd','ai','sketch','fig','blend','pack','idx','bin','dat','dmg','iso'
  ];

  /* extension -> language id. The id drives both the source parser and the
     algorithm rules, so keep it stable. */
  var LANG = {
    py:'python', pyw:'python', pyi:'python',
    js:'javascript', mjs:'javascript', cjs:'javascript', jsx:'javascript',
    ts:'typescript', tsx:'typescript', mts:'typescript', cts:'typescript',
    java:'java', kt:'kotlin', kts:'kotlin', scala:'scala', groovy:'groovy',
    c:'c', h:'c',
    cpp:'cpp', cc:'cpp', cxx:'cpp', 'c++':'cpp', hpp:'cpp', hh:'cpp', hxx:'cpp', ipp:'cpp',
    cs:'csharp', dart:'dart', go:'go', rs:'rust', swift:'swift',
    rb:'ruby', php:'php', pl:'perl', pm:'perl', lua:'lua', r:'r',
    m:'objc', mm:'objc', vb:'vb', fs:'fsharp', ex:'elixir', exs:'elixir',
    erl:'erlang', hs:'haskell', ml:'ocaml', jl:'julia', nim:'nim', zig:'zig',
    sh:'shell', bash:'shell', zsh:'shell', ps1:'powershell', bat:'batch', cmd:'batch',
    sql:'sql', html:'html', htm:'html', vue:'vue', svelte:'svelte',
    css:'css', scss:'css', sass:'css', less:'css',
    json:'json', yml:'yaml', yaml:'yaml', toml:'toml', ini:'ini', xml:'xml',
    md:'markdown', markdown:'markdown', rst:'text', txt:'text', csv:'data',
    env:'config', gradle:'groovy', cmake:'cmake', mk:'make', dockerfile:'docker'
  };

  /* Languages the flowchart extractor understands. Anything else can still be
     read and analysed, it just can't be turned into a control-flow diagram. */
  var FLOWABLE = {
    python:1, javascript:1, typescript:1, java:1, c:1, cpp:1, csharp:1,
    dart:1, go:1, rust:1, swift:1, kotlin:1, php:1, ruby:1
  };

  function ext(path) {
    var base = path.split('/').pop().toLowerCase();
    if (base === 'dockerfile' || base === 'makefile' || base === 'cmakelists.txt') {
      return base.replace('.txt', '');
    }
    var i = base.lastIndexOf('.');
    return i > 0 ? base.slice(i + 1) : '';
  }

  FF.langOf = function (path) {
    var e = ext(path);
    if (e === 'makefile') return 'make';
    if (e === 'cmakelists') return 'cmake';
    return LANG[e] || (e ? 'other' : 'text');
  };

  FF.isFlowable = function (lang) { return !!FLOWABLE[lang]; };

  function skipReason(path, size) {
    var parts = path.split('/');
    for (var i = 0; i < parts.length - 1; i++) {
      if (SKIP_DIRS.indexOf(parts[i]) >= 0) return parts[i] + '/';
    }
    if (BINARY_EXT.indexOf(ext(path)) >= 0) return 'binary';
    if (size > 1024 * 1024) return 'over 1 MB';
    return '';
  }

  /* A file that claims to be text but holds NULs is really a binary with a
     misleading name — decoding it produces replacement-character soup. */
  function looksBinary(bytes) {
    var n = Math.min(bytes.length, 1024), nul = 0;
    for (var i = 0; i < n; i++) if (bytes[i] === 0) nul++;
    return nul > 0;
  }

  var dec = new TextDecoder('utf-8', { fatal: false });

  /* ---------- building the model --------------------------------------- */
  /* raw: [{path, bytes}] with '/'-separated paths. Returns the project. */
  FF.buildProject = function (name, raw) {
    /* Every ingestion route lands here — folder picker, drag-and-drop, zip — so
       this is the one place that has to distrust a path, and the only one that
       needs to. A refused entry is remembered, not dropped: `unsafe` is what the
       diagnostics panel reports. */
    var unsafe = [];
    raw = (raw || []).filter(function (r) {
      var p = FF.safePath(r.path);
      if (!p) { unsafe.push(String(r.path)); return false; }
      r.path = p;
      return true;
    });

    // Drop the single wrapper folder a zip usually has, so paths read as
    // "src/app.js" rather than "my-project-main/src/app.js".
    var root = commonRoot(raw.map(function (r) { return r.path; }));
    var files = [];

    raw.forEach(function (r) {
      var path = root ? r.path.slice(root.length) : r.path;
      if (!path || /(^|\/)\.DS_Store$/.test(path) || /(^|\/)Thumbs\.db$/i.test(path)) return;

      var size = r.bytes ? r.bytes.length : 0;
      var f = {
        path: path,
        name: path.split('/').pop(),
        dir: path.indexOf('/') >= 0 ? path.slice(0, path.lastIndexOf('/')) : '',
        size: size,
        lang: FF.langOf(path),
        skip: r.error ? 'unreadable' : skipReason(path, size),
        text: null,
        lines: 0,
        isTestOrDemo: FF.isTestOrDemoPath ? FF.isTestOrDemoPath(path) : false
      };
      if (!f.skip && r.bytes) {
        if (looksBinary(r.bytes)) f.skip = 'binary';
        else {
          f.text = dec.decode(r.bytes);
          f.lines = f.text.length ? f.text.split('\n').length : 0;
        }
      }
      files.push(f);
    });

    files.sort(function (a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : 0; });

    return {
      name: (root ? root.replace(/\/$/, '') : name) || 'project',
      files: files,
      tree: makeTree(files),
      byPath: index(files),
      unsafe: unsafe,   // entry names refused as unsafe; reported, never read
      analysis: null    // filled in by analyze.js
    };
  };

  function index(files) {
    var m = {};
    files.forEach(function (f) { m[f.path] = f; });
    return m;
  }

  /* The longest leading "dir/" every path shares. */
  function commonRoot(paths) {
    if (!paths.length) return '';
    var first = paths[0].split('/');
    if (first.length < 2) return '';
    var depth = first.length - 1;
    for (var i = 1; i < paths.length; i++) {
      var p = paths[i].split('/');
      var d = 0;
      while (d < depth && d < p.length - 1 && p[d] === first[d]) d++;
      depth = d;
      if (!depth) return '';
    }
    return depth ? first.slice(0, depth).join('/') + '/' : '';
  }

  /* Flat paths -> nested folders. Folders sort before files, both A-Z, which
     is what every file explorer does and what people expect to scan. */
  function makeTree(files) {
    var rootNode = { name: '', path: '', dir: true, children: [], map: {} };
    files.forEach(function (f) {
      var parts = f.path.split('/');
      var cur = rootNode;
      for (var i = 0; i < parts.length - 1; i++) {
        var seg = parts[i];
        if (!cur.map[seg]) {
          var d = { name: seg, path: parts.slice(0, i + 1).join('/'),
                    dir: true, children: [], map: {},
                    skipped: SKIP_DIRS.indexOf(seg) >= 0 };
          cur.map[seg] = d;
          cur.children.push(d);
        }
        cur = cur.map[seg];
      }
      cur.children.push({ name: f.name, path: f.path, dir: false, file: f });
    });

    (function sortRec(n) {
      n.children.sort(function (a, b) {
        if (a.dir !== b.dir) return a.dir ? -1 : 1;
        return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1;
      });
      delete n.map;
      n.children.forEach(function (c) { if (c.dir) sortRec(c); });
    })(rootNode);

    return rootNode;
  }

  /* ---------- reading the two upload shapes ---------------------------- */

  /* A <input type=file webkitdirectory> FileList. */
  FF.readFileList = function (list, onProgress) {
    var arr = Array.prototype.slice.call(list);
    var out = [], done = 0;

    function one(f) {
      var path = f.webkitRelativePath || f.name;
      // Don't spend time decoding a 200 MB video just to skip it.
      if (skipReason(path, f.size)) {
        out.push({ path: path, bytes: new Uint8Array(0), stubSize: f.size });
        return Promise.resolve();
      }
      return f.arrayBuffer().then(function (buf) {
        out.push({ path: path, bytes: new Uint8Array(buf) });
      }, function () {
        out.push({ path: path, bytes: null, error: true });
      });
    }

    function next(i) {
      if (i >= arr.length) return Promise.resolve(out);
      // Batch of 16: enough parallelism to saturate the disk, few enough that
      // a 20k-file folder doesn't open 20k handles at once.
      var batch = arr.slice(i, i + 16).map(one);
      return Promise.all(batch).then(function () {
        done += batch.length;
        if (onProgress) onProgress(Math.min(done, arr.length), arr.length);
        return next(i + 16);
      });
    }
    return next(0);
  };

  /* Streaming version: yields files incrementally via onFile callback.
     Allows the UI to update the tree as files arrive. */
  FF.readFileListStream = function (list, onFile, onProgress) {
    var arr = Array.prototype.slice.call(list);
    var done = 0, total = arr.length;
    var active = 0, idx = 0;
    var MAX_CONCURRENT = 16;

    return new Promise(function (resolve, reject) {
      function schedule() {
        while (active < MAX_CONCURRENT && idx < total) {
          var i = idx++;
          var f = arr[i];
          var path = f.webkitRelativePath || f.name;
          active++;

          if (skipReason(path, f.size)) {
            onFile({ path: path, bytes: new Uint8Array(0), stubSize: f.size, index: i });
            active--;
            done++;
            if (onProgress) onProgress(done, total);
            schedule();
            continue;
          }

          f.arrayBuffer().then(function (buf) {
            onFile({ path: path, bytes: new Uint8Array(buf), index: i });
          }, function () {
            onFile({ path: path, bytes: null, error: true, index: i });
          }).then(function () {
            active--;
            done++;
            if (onProgress) onProgress(done, total);
            schedule();
          });
        }
        if (active === 0 && idx >= total) resolve();
      }
      schedule();
    });
  };

  /* Files dropped as DataTransferItems — or as the entries a caller already
     resolved out of them, which is what the drop handler has in hand by the time
     it has checked whether the drop was a single .zip. Either shape is accepted:
     an entry has no webkitGetAsEntry of its own, and asking an item for one twice
     is not possible, so "resolve it if it isn't resolved" is the whole rule.
     Entries may be folders, hence the walk. */
  FF.readDrop = function (items) {
    var out = [];
    function walkEntry(entry, prefix) {
      if (!entry) return Promise.resolve();
      if (entry.isFile) {
        return new Promise(function (res) {
          entry.file(function (f) {
            var path = prefix + entry.name;
            if (skipReason(path, f.size)) { out.push({ path: path, bytes: new Uint8Array(0) }); return res(); }
            f.arrayBuffer().then(function (b) {
              out.push({ path: path, bytes: new Uint8Array(b) }); res();
            }, function () { out.push({ path: path, bytes: null, error: true }); res(); });
          }, function () { res(); });
        });
      }
      // readEntries only ever returns a page at a time; keep asking until empty.
      var reader = entry.createReader();
      return new Promise(function (res) {
        var all = [];
        (function page() {
          reader.readEntries(function (batch) {
            if (!batch.length) {
              Promise.all(all.map(function (e) {
                return walkEntry(e, prefix + entry.name + '/');
              })).then(res, res);
              return;
            }
            all = all.concat(Array.prototype.slice.call(batch));
            page();
          }, function () { res(); });
        })();
      });
    }

    var roots = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var e = it && it.webkitGetAsEntry ? it.webkitGetAsEntry() : it;
      if (e && (e.isFile || e.isDirectory)) roots.push(e);
    }
    return Promise.all(roots.map(function (e) { return walkEntry(e, ''); }))
      .then(function () { return out; });
  };

})(window.FF);
