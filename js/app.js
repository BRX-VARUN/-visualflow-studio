/* ==========================================================================
   app.js — the shell that keeps three views honest
   --------------------------------------------------------------------------
   ONE rule governs the whole file: whichever view the user is typing in is the
   *origin*, and the origin is never re-written from the IR. Rewriting a
   textarea while someone types in it would fight the caret. Every other view
   is regenerated from scratch.

   Code / Algorithm edits  -> parse -> IR -> redraw the other two
   Flowchart edits         -> mutate IR directly -> regenerate both text views
   ========================================================================== */

(function (FF) {
  'use strict';

  function $(id) { return document.getElementById(id); }

  var S = {
    program: [],
    tab: 'code',
    selectedId: null,
    origin: '',
    view: { zoom: 1, panX: 0, panY: 0 },
    fitted: false,
    // true once the view has been zoomed or dragged by hand. A resize re-fits
    // while this is false, and only clamps once the user has taken control.
    userView: false,
    panned: false,
    errLine: 0,
    /* Whether that red line came from the parser. A run that fails marks the line
       it died on too, and Run must not mistake yesterday's runtime error for code
       that will not parse and refuse to run at all. */
    badParse: false,

    /* the Code tab's language. Pseudocode is two-way with the flowchart;
       javascript and python are real source, drawn one way. */
    mode: 'pseudocode',
    // One buffer per mode, so switching language does not lose what you typed.
    buf: { pseudocode: '', javascript: '', python: '' },
    run: null,        // the last FF.run result
    step: -1,         // where the scrubber is inside run.trace, -1 = not stepping
    dirty: false,     // the Code text has changed since the last parse
    ed: null          // the FF.editor handle for the Code tab
  };

  var E = {};

  /* ====================================================================== */
  /* status / toast                                                          */
  /* ====================================================================== */

  function status(msg, bad) {
    E.status.classList.toggle('is-error', !!bad);
    E.statusMsg.textContent = msg;
  }

  var toastTimer = null;
  function toast(msg) {
    E.toast.textContent = msg;
    E.toast.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { E.toast.classList.remove('is-on'); }, 1900);
  }

  /* ====================================================================== */
  /* the sync core                                                           */
  /* ====================================================================== */

  function setProgram(program, origin) {
    S.program = program;
    S.origin = origin;
    /* An import is the only thing that has a file behind it. Anything else —
       an example, a hand edit, a re-parse — invalidates the line numbers, so the
       inspector must stop offering a source it can no longer vouch for. */
    if (origin !== 'import') S.srcPath = null;
    FF.patchBlocks(S.program);

    // Drop a selection that no longer exists. Re-parsing a text view mints
    // fresh ids for every node, so this fires on most Code/Algorithm edits —
    // the inspector has to be re-rendered or it keeps showing a dead node.
    var lost = false;
    if (S.selectedId && !FF.find(S.program, S.selectedId)) {
      S.selectedId = null;
      lost = true;
    }

    // 'src' means the IR was read out of JavaScript or Python source. Writing
    // FF.genCode over that would replace the user's own file with pseudocode,
    // so the Code box owns its text in those modes and only the diagram and the
    // Algorithm view are regenerated.
    if (origin !== 'code' && origin !== 'src') {
      E.code.value = FF.genCode(S.program);
      gutter(E.code, E.codeGutter);
    }
    if (origin !== 'algo') {
      E.algo.value = FF.genAlgorithm(S.program);
      gutter(E.algo, E.algoGutter);
    }
    drawFlow();
    if (lost) renderInspector();

    E.statusSrc.textContent = 'source: ' + ({ code: 'Code', algo: 'Algorithm',
                                             flow: 'Flowchart', src: MODE_LABEL[S.mode],
                                             'import': 'Imported file' }[origin] || '—');
    if (!FF.validateFlowchart) E.flowCount.textContent = FF.count(S.program) + ' statements';
  }

  /* A text view changed. Parse it; on failure keep the last good IR so the
     flowchart doesn't blink out from under a half-typed line. */
  function fromText(which) {
    // In JavaScript/Python mode the Code box holds real source, which reads a
    // different road (fromCode), and the Algorithm box is a generated view of
    // it — editing it back would need pseudocode, so it is read-only there.
    if (S.mode !== 'pseudocode') {
      if (which === 'code') { fromCode(); return; }
      return;
    }
    var text = which === 'code' ? E.code.value : E.algo.value;
    var parse = which === 'code' ? FF.parseCode : FF.parseAlgorithm;
    var ta = which === 'code' ? E.code : E.algo;
    var g  = which === 'code' ? E.codeGutter : E.algoGutter;
    if (which === 'code') { S.dirty = false; S.buf.pseudocode = text; }
    try {
      var program = parse(text);
      var wasBad = S.errLine;
      S.errLine = 0;
      S.badParse = false;
      setProgram(program, which);
      // setProgram leaves the origin's gutter alone (it owns its own text), so
      // clearing the red line after a recovery has to happen here.
      if (wasBad) gutter(ta, g);
      status('In sync — ' + FF.count(program) + ' statements');
    } catch (err) {
      S.errLine = err.line || 0;
      S.badParse = true;
      status('Line ' + (err.line || '?') + ': ' + (err.message || err), true);
      gutter(ta, g);
    }
  }

  /* The flowchart changed structurally. */
  function fromFlow(msg) {
    // Every structural flowchart edit funnels through here, which makes this
    // the one honest place to refuse them: a shape cannot be turned back into
    // somebody's own JavaScript, so in source modes the diagram is a picture of
    // the code and the code stays the original.
    if (S.mode !== 'pseudocode') {
      fromCode();
      toast('The flowchart is read-only in ' + MODE_LABEL[S.mode] + ' — edit the code');
      return;
    }
    FF.patchBlocks(S.program);
    S.errLine = 0;
    S.badParse = false;
    setProgram(S.program, 'flow');
    status(msg || ('In sync — ' + FF.count(S.program) + ' statements'));
  }

  /* ====================================================================== */
  /* gutters                                                                 */
  /* ====================================================================== */

  function gutter(ta, g) {
    var n = ta.value.split('\n').length;
    var html = '';
    for (var i = 1; i <= n; i++) {
      html += (i === S.errLine ? '<span class="bad">' + i + '</span>' : i);
      if (i < n) html += '\n';
    }
    g.innerHTML = html;
    g.scrollTop = ta.scrollTop;
    // The Code box has a coloured mirror behind it. Every path that changes its
    // text already lands here, so this is the one place the repaint belongs —
    // editor.js deliberately does not listen for 'input' itself, which keeps it
    // at one scan per keystroke instead of two.
    if (ta === E.code && S.ed) S.ed.paint();
  }

  /* ====================================================================== */
  /* flowchart drawing                                                       */
  /* ====================================================================== */

  function drawFlow() {
    var lay = FF.layout(S.program);
    FF.renderFlow(E.svg, lay, {
      selectedId: S.selectedId,
      onSelect: function (id) {
        if (S.panned) return;              // that was a drag, not a click
        select(id);
      },
      onOpen: function () {
        E.fText.focus();
        E.fText.select();
      }
    });
    // Only fit once the canvas has a real size. While the Flowchart tab is
    // hidden its container measures 0, so fitting there would lock in a bogus
    // zoom; switchTab('flow') runs the first real fit instead.
    if (!S.fitted && S.tab === 'flow') { fit(); S.fitted = true; }
    else FF.applyTransform(E.svg, S.view);
    zoomRead();
    renderFlowAudit(lay);
  }

  function renderFlowAudit(lay) {
    if (!E.flowAudit || !FF.validateFlowchart) return;
    while (E.flowAudit.firstChild) E.flowAudit.removeChild(E.flowAudit.firstChild);

    var val = FF.validateFlowchart(S.program);
    var geo = FF.auditFlowLayout ? FF.auditFlowLayout(lay) : { ok: true, nodeOverlaps: 0, textOverflows: 0 };

    if (E.flowCount) {
      var issueN = val.errors.length + val.warnings.length;
      E.flowCount.textContent = FF.count(S.program) + ' statements · ' +
        (val.isValid && geo.ok ? (issueN ? issueN + ' warning' : 'CFG ✓') : val.errors.length + ' error(s)');
    }

    var box = document.createElement('div');
    box.className = 'ev-card-box';

    var badge = document.createElement('span');
    badge.className = 'ev-card-badge ' + (val.isValid && geo.ok ? (val.warnings.length ? 'lv-MEDIUM' : 'lv-HIGH') : 'lv-LOW');
    badge.textContent = val.isValid && geo.ok
      ? 'CFG VALID · ' + val.stats.nodes + ' nodes · ' + val.stats.edges + ' edges · 0 overlaps'
      : 'PRE-FLIGHT AUDIT · ' + val.errors.length + ' error(s)';
    box.appendChild(badge);

    function appendList(title, items, cls, prefix) {
      if (!items || !items.length) return;
      var h = document.createElement('p');
      h.className = 'muted';
      h.style.margin = '8px 0 4px';
      h.style.fontSize = '11px';
      h.textContent = title;
      box.appendChild(h);
      items.forEach(function (it) {
        var row = document.createElement('div');
        row.className = 'diag-row ' + cls;
        var lv = document.createElement('span');
        lv.className = 'lv';
        lv.textContent = prefix || it.code || 'INFO';
        var dm = document.createElement('span');
        dm.className = 'dm';
        dm.textContent = it.message;
        row.appendChild(lv);
        row.appendChild(dm);
        box.appendChild(row);
      });
    }

    appendList('Validation Errors', val.errors, 'lv-ERROR');
    appendList('Warnings', val.warnings, 'lv-WARNING');
    appendList('Recommendations (separate)', val.recommendations, 'lv-INFO', 'TIP');

    E.flowAudit.appendChild(box);
  }

  function select(id) {
    S.selectedId = id;
    Array.prototype.forEach.call(E.svg.querySelectorAll('.ff-node'), function (g) {
      g.classList.toggle('is-selected', g.getAttribute('data-id') === id);
    });
    renderInspector();
  }

  /* ---- zoom / pan ---- */

  function clampZoom(z) { return Math.min(4, Math.max(0.15, z)); }

  function zoomRead() { E.zoomRead.textContent = Math.round(S.view.zoom * 100) + '%'; }

  /* Never let the diagram leave the viewport completely. Without this, panning
     hard in one direction — or just shrinking the window after a Fit, which
     leaves panX sized for the old width — strands you on a blank canvas with no
     obvious way back. Keeps at least VISIBLE px of the diagram on screen. */
  var VISIBLE = 60;

  function clampPan() {
    var vw = Number(E.svg.dataset.vw) || 800, vh = Number(E.svg.dataset.vh) || 600;
    var w = (Number(E.svg.dataset.w) || 800) * S.view.zoom;
    var h = (Number(E.svg.dataset.h) || 600) * S.view.zoom;
    var mx = Math.min(VISIBLE, w), my = Math.min(VISIBLE, h);
    S.view.panX = Math.min(vw - mx, Math.max(mx - w, S.view.panX));
    S.view.panY = Math.min(vh - my, Math.max(my - h, S.view.panY));
  }

  function apply() { clampPan(); FF.applyTransform(E.svg, S.view); zoomRead(); }

  function zoomAt(mx, my, k) {
    var z0 = S.view.zoom, z1 = clampZoom(z0 * k);
    if (z1 === z0) return;
    S.view.panX = mx - (mx - S.view.panX) * (z1 / z0);
    S.view.panY = my - (my - S.view.panY) * (z1 / z0);
    S.view.zoom = z1;
    S.userView = true;
    apply();
  }

  function fit() {
    var vw = Number(E.svg.dataset.vw) || 800, vh = Number(E.svg.dataset.vh) || 600;
    var w  = Number(E.svg.dataset.w)  || 800, h  = Number(E.svg.dataset.h)  || 600;
    var z = clampZoom(Math.min(vw / w, vh / h, 1.6));
    S.view.zoom = z;
    S.view.panX = (vw - w * z) / 2;
    S.view.panY = Math.max(0, (vh - h * z) / 2);
    S.userView = false;
    apply();
  }

  function wireCanvas() {
    E.canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        var r = E.canvas.getBoundingClientRect();
        zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.12 : 1 / 1.12);
      } else {
        S.view.panX -= e.deltaX;
        S.view.panY -= e.deltaY;
        S.userView = true;
        apply();
      }
    }, { passive: false });

    var drag = null;

    function endDrag() {
      drag = null;
      E.canvas.classList.remove('is-panning');
      // Let the click event fire first, then clear the suppression flag.
      setTimeout(function () { S.panned = false; }, 0);
    }

    E.canvas.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, px: S.view.panX, py: S.view.panY, moved: 0 };
      S.panned = false;
    });
    window.addEventListener('mousemove', function (e) {
      if (!drag) return;
      // A button released outside the window never sends us a mouseup, which
      // left drag non-null and S.panned true — silently killing node selection
      // until the next in-page release. The first move back in with no button
      // held says the release already happened, so end the drag here. Strict
      // === 0 so a browser without .buttons (undefined) keeps panning.
      if (e.buttons === 0) { endDrag(); return; }
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved = Math.max(drag.moved, Math.abs(dx) + Math.abs(dy));
      if (drag.moved < 4) return;
      S.panned = true;
      E.canvas.classList.add('is-panning');
      S.view.panX = drag.px + dx;
      S.view.panY = drag.py + dy;
      S.userView = true;
      apply();
    });
    window.addEventListener('mouseup', function () {
      if (!drag) return;
      endDrag();
    });

    window.addEventListener('resize', function () {
      FF.syncViewBox(E.svg);
      // A Fit computed for the old width strands the diagram off-screen at the
      // new one, so redo it — unless the user has since set their own view,
      // in which case clamping is enough to keep it reachable.
      if (S.userView) apply();
      else fit();
    });
  }

  /* ====================================================================== */
  /* inspector                                                               */
  /* ====================================================================== */

  function buildSelect(sel, pairs) {
    sel.innerHTML = '';
    pairs.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p[0]; o.textContent = p[1];
      sel.appendChild(o);
    });
  }

  function buildSymbolSelect(sel) {
    sel.innerHTML = '';
    var groups = [];
    Object.keys(FF.SYMBOLS).forEach(function (k) {
      var g = FF.SYMBOLS[k].group;
      if (groups.indexOf(g) < 0) groups.push(g);
    });
    groups.forEach(function (g) {
      var og = document.createElement('optgroup');
      og.label = g;
      Object.keys(FF.SYMBOLS).forEach(function (k) {
        if (FF.SYMBOLS[k].group !== g) return;
        var o = document.createElement('option');
        o.value = k; o.textContent = FF.SYMBOLS[k].label;
        og.appendChild(o);
      });
      sel.appendChild(og);
    });
  }

  function renderInspector() {
    var hit = S.selectedId ? FF.find(S.program, S.selectedId) : null;
    if (!hit) {
      E.inspectEmpty.classList.remove('hidden');
      E.inspectForm.classList.add('hidden');
      markPalette(null);
      return;
    }
    E.inspectEmpty.classList.add('hidden');
    E.inspectForm.classList.remove('hidden');

    var n = hit.node;
    if (document.activeElement !== E.fText) E.fText.value = n.text || '';
    E.fType.value = n.type;
    E.fSymbol.value = n.symbol || FF.DEFAULT_SYMBOL[n.type] || 'process';

    /* Part 6: only an imported node has a source, and only while the file it came
       from is still the loaded project. */
    var src = (S.srcPath && n.srcLine > 0) ? S.srcPath + ':' + n.srcLine : '';
    E.fSrcWrap.hidden = !src;
    if (src) E.fSrc.textContent = src;

    E.fUntilWrap.classList.toggle('hidden', n.type !== 'dowhile');
    if (n.type === 'dowhile') {
      var want = n.until ? 'until' : 'while';
      Array.prototype.forEach.call(
        document.querySelectorAll('input[name="f-until"]'),
        function (r) { r.checked = (r.value === want); });
    }

    // Start and End are structural. So is everything, in source modes: the
    // diagram is drawn FROM the code there, and an edit here would be undone by
    // the next keystroke — so the controls are greyed rather than lying.
    var locked = (n.type === 'start' || n.type === 'end' || S.mode !== 'pseudocode');
    E.fDel.disabled = locked;
    E.fUp.disabled = locked;
    E.fDown.disabled = locked;
    E.fDup.disabled = locked;
    E.fText.readOnly = (S.mode !== 'pseudocode');
    E.fType.disabled = locked;
    E.fSymbol.disabled = (S.mode !== 'pseudocode');

    markPalette(E.fSymbol.value);
  }

  /* ---- type changes must not silently eat child statements ---- */
  function changeType(hit, newType) {
    var n = hit.node;
    if (n.type === newType) return;

    var oldKeys = FF.BLOCK_KEYS[n.type] || [];
    var orphans = [];
    oldKeys.forEach(function (k) {
      orphans = orphans.concat(n[k] || []);
      delete n[k];
    });

    var wasDefaultSymbol = (n.symbol === (FF.DEFAULT_SYMBOL[n.type] || 'process'));
    n.type = newType;
    if (wasDefaultSymbol) n.symbol = FF.DEFAULT_SYMBOL[newType] || 'process';
    if (newType !== 'dowhile') delete n.until;

    var newKeys = FF.BLOCK_KEYS[newType] || [];
    newKeys.forEach(function (k) { n[k] = []; });

    if (newKeys.length) {
      n[newKeys[0]] = orphans;
      fromFlow();
    } else if (orphans.length) {
      // No block to hold them — promote them to siblings rather than delete.
      var args = [hit.index + 1, 0].concat(orphans);
      hit.block.splice.apply(hit.block, args);
      fromFlow(orphans.length + ' nested statement(s) moved out to the same level');
    } else {
      fromFlow();
    }
  }

  var textTimer = null;
  function wireInspector() {
    E.fText.addEventListener('input', function () {
      var hit = S.selectedId && FF.find(S.program, S.selectedId);
      if (!hit) return;
      hit.node.text = E.fText.value.replace(/\s*\n\s*/g, ' ');
      clearTimeout(textTimer);
      textTimer = setTimeout(function () { fromFlow(); }, 180);
    });

    E.fType.addEventListener('change', function () {
      var hit = S.selectedId && FF.find(S.program, S.selectedId);
      if (!hit) return;
      changeType(hit, E.fType.value);
      renderInspector();
    });

    E.fSymbol.addEventListener('change', function () {
      var hit = S.selectedId && FF.find(S.program, S.selectedId);
      if (!hit) return;
      hit.node.symbol = E.fSymbol.value;
      fromFlow();
      markPalette(E.fSymbol.value);
    });

    Array.prototype.forEach.call(
      document.querySelectorAll('input[name="f-until"]'),
      function (r) {
        r.addEventListener('change', function () {
          var hit = S.selectedId && FF.find(S.program, S.selectedId);
          if (!hit || hit.node.type !== 'dowhile') return;
          hit.node.until = (r.value === 'until');
          fromFlow();
        });
      });

    E.fUp.addEventListener('click',   function () { nudge(-1); });
    E.fDown.addEventListener('click', function () { nudge(+1); });

    /* Part 6: back to the file, in the Project tab's own source view. One source
       view for the application — this tab does not render a second one. */
    E.fSrc.addEventListener('click', function () {
      var hit = S.selectedId && FF.find(S.program, S.selectedId);
      if (!hit || !S.srcPath || !(FF.explorer && FF.explorer.showSource)) return;
      switchTab('proj');
      if (!FF.explorer.showSource(S.srcPath, hit.node.srcLine)) {
        status('That file is no longer in the loaded project', true);
      }
    });

    E.fDup.addEventListener('click', function () {
      var hit = S.selectedId && FF.find(S.program, S.selectedId);
      if (!hit || hit.node.type === 'start' || hit.node.type === 'end') return;
      var copy = FF.clone(hit.node);
      if (hit.node.until != null) copy.until = hit.node.until;
      hit.block.splice(hit.index + 1, 0, copy);
      S.selectedId = copy.id;
      fromFlow('Duplicated');
      renderInspector();
    });

    E.fDel.addEventListener('click', function () { removeSelected(); });

    ['before', 'after', 'into'].forEach(function (where) {
      E['f' + where[0].toUpperCase() + where.slice(1)]
        .addEventListener('click', function () { insertNew(where); });
    });
  }

  function nudge(dir) {
    if (!S.selectedId) return;
    var hit = FF.find(S.program, S.selectedId);
    if (!hit || hit.node.type === 'start' || hit.node.type === 'end') return;
    // Don't let a statement swap past the enclosing terminators.
    var t = hit.block[hit.index + dir];
    if (t && (t.type === 'start' || t.type === 'end')) return;
    if (!FF.move(S.program, S.selectedId, dir)) return;
    fromFlow('Moved');
  }

  function removeSelected() {
    if (!S.selectedId) return;
    var hit = FF.find(S.program, S.selectedId);
    if (!hit) return;
    if (hit.node.type === 'start' || hit.node.type === 'end') {
      toast('Start and End are always kept');
      return;
    }
    var kids = FF.count([hit.node]) - 1;
    if (kids > 0 && !confirm('Delete this statement and the ' + kids +
                             ' statement(s) nested inside it?')) return;
    FF.remove(S.program, S.selectedId);
    S.selectedId = null;
    fromFlow('Deleted');
    renderInspector();
  }

  function newNode(type, symbol) {
    var n = FF.node(type, FF.PLACEHOLDER[type] != null ? FF.PLACEHOLDER[type] : '', symbol);
    var keys = FF.BLOCK_KEYS[type];
    // Seed block bodies: the text grammar cannot express an empty block.
    if (keys) n[keys[0]] = [FF.node('process', 'do something')];
    return n;
  }

  function insertNew(where) {
    var type = E.fNewType.value;
    var node = newNode(type);
    if (!S.selectedId) { appendStatement(node); }
    else {
      var hit = FF.find(S.program, S.selectedId);
      if (hit && where === 'before' && hit.node.type === 'start') where = 'after';
      if (hit && where === 'after'  && hit.node.type === 'end')   where = 'before';
      if (where === 'into' && !FF.BLOCK_KEYS[hit && hit.node.type]) {
        toast('That statement has no inside — added after it instead');
        where = 'after';
      }
      FF.insert(S.program, S.selectedId, node, where);
    }
    S.selectedId = node.id;
    fromFlow('Inserted ' + type);
    renderInspector();
    E.fText.focus();
    E.fText.select();
  }

  /* Append just before the closing terminator, so End stays last. */
  function appendStatement(node) {
    var last = S.program[S.program.length - 1];
    if (last && last.type === 'end') S.program.splice(S.program.length - 1, 0, node);
    else S.program.push(node);
  }

  /* ====================================================================== */
  /* symbol palette                                                          */
  /* ====================================================================== */

  var NSVG = 'http://www.w3.org/2000/svg';

  function preview(symbol) {
    var meta = FF.SYMBOLS[symbol] || {};
    var shape = FF.shapeFor(symbol);
    var w = 46, h = 28;
    if (meta.aspect === 'circle' || meta.aspect === 'small') { w = 28; h = 28; }
    if (meta.aspect === 'stadium') { h = 24; }

    var svg = document.createElementNS(NSVG, 'svg');
    svg.setAttribute('viewBox', '-4 -7 ' + (w + 8) + ' ' + (h + 14));
    svg.setAttribute('width', w + 8);
    svg.setAttribute('height', h + 14);

    shape.build(w, h).forEach(function (p) {
      var e = document.createElementNS(NSVG, p.tag);
      for (var k in p.attrs) if (p.attrs.hasOwnProperty(k)) e.setAttribute(k, p.attrs[k]);
      e.setAttribute('class', p.role === 'deco' ? 'p-deco' : (p.open ? 'p-body p-open' : 'p-body'));
      svg.appendChild(e);
    });
    return svg;
  }

  function buildPalette() {
    var groups = [];
    Object.keys(FF.SYMBOLS).forEach(function (k) {
      var g = FF.SYMBOLS[k].group;
      if (groups.indexOf(g) < 0) groups.push(g);
    });

    groups.forEach(function (g) {
      var box = document.createElement('div');
      box.className = 'pal-group';
      var h3 = document.createElement('h3');
      h3.textContent = g;
      box.appendChild(h3);

      var grid = document.createElement('div');
      grid.className = 'pal-grid';

      Object.keys(FF.SYMBOLS).forEach(function (k) {
        if (FF.SYMBOLS[k].group !== g) return;
        var item = document.createElement('button');
        item.type = 'button';
        item.className = 'pal-item';
        item.dataset.symbol = k;
        item.title = FF.SYMBOLS[k].label;
        item.appendChild(preview(k));
        var cap = document.createElement('span');
        cap.textContent = FF.SYMBOLS[k].label.replace(/\s*\(.*\)$/, '');
        item.appendChild(cap);
        item.addEventListener('click', function () { applySymbol(k); });
        grid.appendChild(item);
      });

      box.appendChild(grid);
      E.palette.appendChild(box);
    });
  }

  function applySymbol(symbol) {
    if (S.selectedId) {
      var hit = FF.find(S.program, S.selectedId);
      if (hit) {
        hit.node.symbol = symbol;
        fromFlow(FF.SYMBOLS[symbol].label + ' applied');
        renderInspector();
        return;
      }
    }
    var node = FF.node('process', FF.SYMBOLS[symbol].label, symbol);
    appendStatement(node);
    S.selectedId = node.id;
    fromFlow('Added ' + FF.SYMBOLS[symbol].label);
    renderInspector();
    toast('Added at the end — edit its text in the Inspector');
  }

  function markPalette(symbol) {
    Array.prototype.forEach.call(E.palette.querySelectorAll('.pal-item'), function (b) {
      b.classList.toggle('is-current', b.dataset.symbol === symbol);
    });
  }

  /* ====================================================================== */
  /* tabs                                                                    */
  /* ====================================================================== */

  function switchTab(name) {
    S.tab = name;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.classList.toggle('is-active', b.dataset.tab === name);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.view'), function (v) {
      v.classList.toggle('is-active', v.dataset.view === name);
    });
    if (name === 'flow') {
      FF.syncViewBox(E.svg);
      if (!S.fitted) { fit(); S.fitted = true; } else apply();
    } else if (name === 'proj') {
      /* The DFD canvas had no size while the tab was hidden, so anything drawn
         before now was measured against zero. Let it re-measure. */
      if (FF.explorer && FF.explorer.shown) FF.explorer.shown();
    } else {
      var ta = name === 'code' ? E.code : E.algo;
      gutter(ta, name === 'code' ? E.codeGutter : E.algoGutter);
      ta.focus();
    }
    /* Last, so every measurement above is taken before anything animates. */
    fresh(name);
  }

  /* The drawing fades up when a tab reveals it. Deliberately tied to reveal and
     not to render: a re-render happens every few hundred milliseconds while
     someone is typing, and fading the diagram in on each keystroke would be
     unusable. The class comes off again when the animation ends so the next
     reveal can restart it. */
  function fresh(name) {
    var view = document.querySelector('.view[data-view="' + name + '"]');
    if (!view) return;
    Array.prototype.forEach.call(view.querySelectorAll('.canvas'), function (c) {
      c.classList.remove('is-fresh');
      void c.offsetWidth;                 /* restart it rather than queue it */
      c.classList.add('is-fresh');
      c.addEventListener('animationend', function off(e) {
        if (e.target.parentNode !== c) return;
        c.classList.remove('is-fresh');
        c.removeEventListener('animationend', off);
      });
    });
  }

  function wireSideTabs() {
    Array.prototype.forEach.call(document.querySelectorAll('.side-tab'), function (b) {
      b.addEventListener('click', function () {
        Array.prototype.forEach.call(document.querySelectorAll('.side-tab'), function (x) {
          x.classList.toggle('is-active', x === b);
        });
        $('side-inspect').classList.toggle('is-active', b.dataset.side === 'inspect');
        $('side-palette').classList.toggle('is-active', b.dataset.side === 'palette');
      });
    });
  }

  /* ====================================================================== */
  /* text editors                                                            */
  /* ====================================================================== */

  var TAB = '    ';

  function lineStart(v, pos) { return v.lastIndexOf('\n', pos - 1) + 1; }

  function wireEditor(ta, g, which) {
    var timer = null;
    ta.addEventListener('input', function () {
      if (which === 'code') { S.dirty = true; unmark(); }
      gutter(ta, g);
      clearTimeout(timer);
      status('typing…');
      timer = setTimeout(function () { fromText(which); }, 380);
    });
    ta.addEventListener('scroll', function () { g.scrollTop = ta.scrollTop; });

    ta.addEventListener('keydown', function (e) {
      /* --- Tab / Shift+Tab: indentation is syntax here, so it must work --- */
      if (e.key === 'Tab') {
        e.preventDefault();
        var v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;

        if (a === b && !e.shiftKey) {
          var col = a - lineStart(v, a);
          var pad = TAB.length - (col % TAB.length);
          insertText(ta, new Array(pad + 1).join(' '));
          return;
        }

        var from = lineStart(v, a);
        var to = v.indexOf('\n', b);
        if (to < 0) to = v.length;
        var lines = v.slice(from, to).split('\n');
        var delta = 0;
        var out = lines.map(function (ln) {
          if (e.shiftKey) {
            var m = ln.match(/^ {1,4}/);
            if (m) { delta -= m[0].length; return ln.slice(m[0].length); }
            return ln;
          }
          delta += TAB.length;
          return TAB + ln;
        }).join('\n');
        ta.value = v.slice(0, from) + out + v.slice(to);
        ta.selectionStart = Math.max(from, a + (e.shiftKey ? -Math.min(TAB.length, a - from) : TAB.length));
        ta.selectionEnd = Math.max(ta.selectionStart, b + delta);
        ta.dispatchEvent(new Event('input'));
        return;
      }

      /* --- Enter: carry the indent, and open a block after a colon --- */
      if (e.key === 'Enter' && !e.shiftKey && ta.selectionStart === ta.selectionEnd) {
        var val = ta.value, p = ta.selectionStart;
        var ls = lineStart(val, p);
        var line = val.slice(ls, p);
        var lead = (line.match(/^ */) || [''])[0];
        /* A colon opens a block in pseudocode and Python; a brace or an open
           bracket does the same job in JavaScript. */
        if (/[:{[(]\s*$/.test(line)) lead += TAB;
        e.preventDefault();
        insertText(ta, '\n' + lead);
        return;
      }
    });
  }

  /* execCommand keeps the browser's native undo stack intact, which a plain
     value assignment would destroy. */
  function insertText(ta, text) {
    var ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
    if (!ok) {
      var v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
      ta.value = v.slice(0, a) + text + v.slice(b);
      ta.selectionStart = ta.selectionEnd = a + text.length;
    }
    ta.dispatchEvent(new Event('input'));
  }

  /* ====================================================================== */
  /* language modes                                                          */
  /* ====================================================================== */
  /* Pseudocode is two-way: text and flowchart are two views of one IR.
     JavaScript and Python are one-way — the source is the truth, the diagram is
     a picture of it. Nothing here tries to turn a shape back into someone's own
     code, because there is no honest way to do that. */

  var MODE_LABEL = { pseudocode: 'Pseudocode', javascript: 'JavaScript', python: 'Python' };

  var ALGO_HINT = 'Numbered steps. Renumbering is automatic — edit the words, ' +
                  'the indentation, or both.';

  var MODE_HINT = {
    pseudocode: 'Structured pseudocode. Indentation defines blocks. Edits flow to the other two tabs.',
    javascript: 'Real JavaScript, run in this page. The flowchart is drawn from it and is read-only.',
    python: 'A working subset of Python, translated to JavaScript to run. The flowchart is read-only.'
  };

  var SEED = {
    javascript: [
      '// Ctrl+Enter runs this. Values come from the Input panel.',
      'var n = Number(input("How many?"));',
      'var total = 1;',
      '',
      'for (var i = 2; i <= n; i++) {',
      '  total = total * i;',
      '}',
      '',
      'print(n + "! = " + total);',
      ''
    ].join('\n'),
    python: [
      '# Ctrl+Enter runs this. Values come from the Input panel.',
      'n = int(input("How many?"))',
      'total = 1',
      '',
      'for i in range(2, n + 1):',
      '    total = total * i',
      '',
      'print(str(n) + "! = " + str(total))',
      ''
    ].join('\n')
  };

  /* Move the Code tab to another language. Each mode keeps its own buffer, so
     switching away and back finds the text where you left it. `force` re-reads
     the buffer for the mode that is already showing — that is how Open… lands a
     file into the editor. */
  function setMode(mode, force) {
    if (!MODE_LABEL[mode]) mode = 'pseudocode';
    var same = (mode === S.mode);
    if (same && !force) return;
    if (!same) S.buf[S.mode] = E.code.value;      // park what is on screen

    S.mode = mode;
    Array.prototype.forEach.call(E.modes.querySelectorAll('.mode'), function (b) {
      var on = b.dataset.mode === mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    E.codeHint.textContent = MODE_HINT[mode];

    var text = S.buf[mode];
    if (!text && mode !== 'pseudocode') text = SEED[mode];
    E.code.value = text || '';
    S.buf[mode] = E.code.value;

    S.errLine = 0;
    S.badParse = false;
    clearRun();
    /* The Algorithm view is generated from the IR either way, but only
       pseudocode can be read back out of it. */
    E.algo.readOnly = (mode !== 'pseudocode');
    E.algoHint.textContent = mode === 'pseudocode'
      ? ALGO_HINT
      : 'Generated from your ' + MODE_LABEL[mode] + ' — read-only in this mode.';

    if (mode === 'pseudocode') fromText('code');
    else fromCode();
    gutter(E.code, E.codeGutter);
    renderInspector();
    E.code.focus();
  }

  /* JavaScript/Python: read the source for a diagram and check that it compiles.
     Nothing is executed here — that is Run's job. */
  function fromCode() {
    var text = E.code.value, lang = S.mode;
    S.dirty = false;
    S.buf[lang] = text;
    var hint = compileHint(text, lang);
    S.errLine = hint ? hint.line : 0;

    var p = FF.parseSource(text, lang);
    if (p) {
      /* Top-level statements are what actually runs, so that is the diagram. A
         file that is nothing but definitions gets its first function instead. */
      var entry = p.top.length ? { top: p.top } : (p.functions[0] || { top: [] });
      var title = p.top.length ? 'Start' : (entry.name || entry.label || 'Start');
      setProgram(FF.sourceToIR(entry, lang, title).program, 'src');
    }
    gutter(E.code, E.codeGutter);
    if (hint) status('Line ' + (hint.line || '?') + ': ' + hint.why, true);
    else status(MODE_LABEL[lang] + ' — ' + FF.count(S.program) + ' statements drawn');
  }

  /* Does this source compile? {line, why} or null. Python is checked after
     translation, which lang.js does line for line, so the number it reports
     still points at the line you typed. */
  function compileHint(text, mode) {
    var code = String(text || '');
    if (mode === 'python') {
      try { code = FF.lang.py2js(code).code; }
      catch (e) { return { line: 0, why: String(e && e.message || e) }; }
    }
    try { new Function(code); return null; }
    catch (e) {
      if (!(e instanceof SyntaxError)) return null;
      return FF.lang.syntaxHint(code) || { line: 0, why: e.message };
    }
  }

  /* ====================================================================== */
  /* the run panel                                                           */
  /* ====================================================================== */
  /* run.js does the running; everything here is presentation. Stepping is a
     replay: the run recorded a trace, and the scrubber walks it afterwards.
     Nothing is suspended, so the numbers you scrub through are the numbers the
     program really had. */

  var READY = 'Ctrl+Enter runs · Ctrl+/ comments';

  function dockTab(which) {
    Array.prototype.forEach.call(document.querySelectorAll('.dock-tab'), function (b) {
      b.classList.toggle('is-active', b.dataset.dock === which);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.dock-panel'), function (p) {
      p.classList.toggle('is-active', p.id === 'dock-' + which);
    });
    if (which === 'in') E.runIn.focus();
  }

  function rowHtml(cls, text) {
    return '<span class="row' + (cls ? ' ' + cls : '') + '">' +
           FF.escapeHtml(String(text)) + '</span>';
  }

  function clearRun() {
    S.run = null;
    stepOff();
    E.runOut.innerHTML = rowHtml('muted',
      'Press Run. Output, errors and the value of every variable land here.');
    E.runVars.innerHTML = '<p class="vempty">Nothing yet — run the code.</p>';
    E.pipOut.textContent = '';
    E.pipVars.textContent = '';
    E.runRead.className = 'run-read';
    E.runRead.textContent = READY;
    if (S.ed) S.ed.row('is-bad', 0);
    traceMark(null);
  }

  /* The text has changed, so the line the last error pointed at is no longer
     the line it was about — drop the marks. The output itself stays: it is a
     true record of the run that happened, and the read-out says so until the
     next Run replaces it. Only pseudocode re-checks itself as you type; in the
     source modes nothing is verified again until you ask it to run. */
  function unmark() {
    if (!S.errLine) return;
    S.errLine = 0;
    S.badParse = false;
    if (S.ed) S.ed.row('is-bad', 0);
    E.runRead.className = 'run-read';
    E.runRead.textContent = READY;
  }

  /* `upto` is a line count: while stepping, output is revealed as far as the
     step reached, which is what makes a print inside a loop readable. */
  function showRun(r, upto) {
    var full = (upto == null);
    var n = full ? r.out.length : Math.min(upto, r.out.length);
    var html = [], i;
    for (i = 0; i < n; i++) html.push(rowHtml('', r.out[i]));
    if (!n) {
      html.push(rowHtml('muted', full ? '(the program printed nothing)'
                                      : '(nothing printed yet)'));
    }
    if (full) {
      for (i = 0; i < r.notes.length; i++) html.push(rowHtml('note', '· ' + r.notes[i]));
      if (r.error) {
        html.push(rowHtml('err', (r.error.line ? 'Line ' + r.error.line + ' — ' : '') +
                                 r.error.msg));
      } else {
        html.push(rowHtml('muted', 'finished in ' + r.ms + ' ms · ' +
                                   r.trace.length + ' step' + (r.trace.length === 1 ? '' : 's')));
      }
    }
    E.runOut.innerHTML = html.join('');
    if (full) E.runOut.scrollTop = E.runOut.scrollHeight;
    E.pipOut.textContent = n ? String(n) : '';
  }

  function showVars(vars, prev, note) {
    var ks = Object.keys(vars || {}).sort(), html = [], i, k;
    if (note) html.push('<p class="vempty">' + FF.escapeHtml(note) + '</p>');
    for (i = 0; i < ks.length; i++) {
      k = ks[i];
      html.push('<div class="vrow' +
                (prev && prev[k] !== vars[k] ? ' is-changed' : '') + '">' +
                '<span class="k">' + FF.escapeHtml(k) + '</span>' +
                '<span class="v">' + FF.escapeHtml(String(vars[k])) + '</span></div>');
    }
    E.runVars.innerHTML = ks.length ? html.join('')
      : '<p class="vempty">No variables — nothing was assigned.</p>';
    E.pipVars.textContent = ks.length ? String(ks.length) : '';
  }

  /* One flowchart node lit at a time. render.js emits `.ff-node[data-id]`, so
     the trace can find its shape without the layout knowing anything about
     running. */
  function traceMark(id, bad) {
    if (!E.svg) return;
    Array.prototype.forEach.call(E.svg.querySelectorAll('.ff-node'), function (g) {
      g.classList.remove('is-trace');
      g.classList.remove('is-fail');
    });
    if (!id) return;
    var g = E.svg.querySelector('.ff-node[data-id="' + id + '"]');
    if (g) g.classList.add(bad ? 'is-fail' : 'is-trace');
  }

  function runNow(stepping) {
    /* Pseudocode runs the IR, so the IR has to be the text on screen — and the
       re-parse is debounced, so it may still be waiting. */
    if (S.mode === 'pseudocode') {
      if (S.dirty) fromText('code');
      if (S.badParse) {
        dockTab('out');
        E.runOut.innerHTML = rowHtml('err', 'Line ' + S.errLine +
          ' does not parse yet — fix it and run again.');
        E.runRead.className = 'run-read is-bad';
        E.runRead.textContent = 'not run';
        return;
      }
    } else {
      S.buf[S.mode] = E.code.value;
    }

    S.errLine = 0;
    S.badParse = false;
    if (S.ed) S.ed.row('is-bad', 0);

    var r;
    try {
      r = FF.run({ mode: S.mode, program: S.program,
                   code: E.code.value, stdin: E.runIn.value });
    } catch (e) {
      /* FF.run swallows program errors itself; anything landing here is a bug
         in the runner, and saying so is better than a silent nothing. */
      r = { ok: false, out: [], trace: [], vars: {}, notes: [], ms: 0,
            error: { msg: 'the runner itself failed: ' + (e && e.message || e), line: 0, id: null } };
    }
    S.run = r;

    dockTab('out');
    showRun(r, null);
    showVars(r.vars, null);

    if (r.error) {
      S.errLine = r.error.line || 0;
      if (S.ed && S.errLine) { S.ed.row('is-bad', S.errLine); S.ed.reveal(S.errLine); }
      traceMark(r.error.id, true);
      E.runRead.className = 'run-read is-bad';
      E.runRead.textContent = r.error.line ? 'error on line ' + r.error.line : 'error';
      status(r.error.msg, true);
    } else {
      E.runRead.className = 'run-read is-ok';
      E.runRead.textContent = 'ran in ' + r.ms + ' ms';
      status('Ran in ' + r.ms + ' ms — ' + r.out.length +
             ' line' + (r.out.length === 1 ? '' : 's') + ' of output');
    }
    /* Repaint once the line is known either way: a run that succeeds has to rub out
       the last run's red number, not just forget it. */
    gutter(E.code, E.codeGutter);

    if (stepping && r.trace.length) stepOn();
    else if (!stepping) stepOff();
  }

  /* ---- the scrubber ---- */

  function stepOn() {
    E.runFoot.classList.add('is-on');
    E.stepRange.max = String(S.run.trace.length - 1);
    setStep(0);
    status('Stepping — ' + S.run.trace.length + ' recorded steps');
  }

  function stepOff() {
    S.step = -1;
    if (E.runFoot) E.runFoot.classList.remove('is-on');
    if (E.stepAt) E.stepAt.textContent = '—';
    if (S.ed) S.ed.row('is-step', 0);
    if (S.run) {
      traceMark(S.run.error ? S.run.error.id : null, true);
      showRun(S.run, null);
      showVars(S.run.vars, null);
    }
  }

  function setStep(i) {
    if (!S.run || !S.run.trace.length) return;
    var tr = S.run.trace;
    i = Math.max(0, Math.min(tr.length - 1, i));
    S.step = i;

    var t = tr[i], back = i > 0 ? tr[i - 1] : null;
    E.stepRange.value = String(i);
    E.stepAt.textContent = (i + 1) + ' / ' + tr.length + (t.line ? ' · line ' + t.line : '');

    if (S.ed) {
      S.ed.row('is-step', t.line || 0);
      if (t.line && S.tab === 'code') S.ed.reveal(t.line);
    }
    traceMark(t.id);
    showRun(S.run, t.o);
    /* IR steps carry their own snapshot. A JavaScript/Python step does not —
       reading every name out of a live scope on every line would cost more than
       the run — so the final values stay up, said plainly. */
    if (t.vars) showVars(t.vars, back && back.vars);
    else showVars(S.run.vars, null, 'Values at the end of the run — ' +
                  MODE_LABEL[S.mode] + ' steps record the line, not the variables.');
  }

  /* ====================================================================== */
  /* open and save real files                                                */
  /* ====================================================================== */

  function openFile(file) {
    if (!file) return;
    var fr = new FileReader();
    fr.onload = function () {
      var lang = FF.langOf(file.name);
      var want = lang === 'python' ? 'python'
               : (lang === 'javascript' ? 'javascript' : 'pseudocode');
      S.buf[want] = String(fr.result || '');
      setMode(want, true);
      switchTab('code');
      toast('Opened ' + file.name + ' as ' + MODE_LABEL[want]);
    };
    fr.onerror = function () { toast('Could not read ' + file.name); };
    fr.readAsText(file);
  }

  function saveCode() {
    var ext = S.mode === 'python' ? 'py' : (S.mode === 'javascript' ? 'js' : 'txt');
    download('program.' + ext, E.code.value);
  }

  /* ====================================================================== */
  /* copy / download / export                                                */
  /* ====================================================================== */

  function activeText() {
    if (S.tab === 'algo') return { text: FF.genAlgorithm(S.program), name: 'algorithm.txt' };
    if (S.tab === 'flow') return { text: FF.flowSvgString(E.svg), name: 'flowchart.svg' };
    /* On the Project tab the thing on screen is a diagram — the DFD or the ER —
       so that is what Copy and Download should hand you, not the pseudocode of
       some other tab. explorer.js knows which one is up. */
    if (S.tab === 'proj') {
      var out = FF.explorer && FF.explorer.svgText && FF.explorer.svgText();
      return out || { text: '', name: 'project-diagram.svg' };
    }
    /* In JavaScript/Python mode the Code box is the original, not a rendering of
       the IR, so hand back exactly what is on screen. */
    if (S.mode !== 'pseudocode') {
      return { text: E.code.value, name: 'program.' + (S.mode === 'python' ? 'py' : 'js') };
    }
    return { text: FF.genCode(S.program), name: 'flowchart.code.txt' };
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { toast('Copied'); },
        function () { legacyCopy(text); });
    } else legacyCopy(text);
  }

  function legacyCopy(text) {
    var t = document.createElement('textarea');
    t.value = text;
    t.style.position = 'fixed';
    t.style.opacity = '0';
    document.body.appendChild(t);
    t.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(t);
    toast(ok ? 'Copied' : 'Copy blocked by the browser — use Download');
  }

  /* One saver for the whole app — FF.download in core.js. This wrapper is only
     here to say so in the way this tab says everything. */
  function download(name, data, mime) {
    FF.download(name, data, mime);
    toast('Saved ' + name);
  }

  var EXT = { python: 'py', javascript: 'js', java: 'java', dart: 'dart', cpp: 'cpp' };

  /* Rasterise an already-standalone SVG string. Shared with the Project tab, which
     has two more canvases to save and no reason to own a second copy of this: the
     awkward part is not the canvas, it is that an <img> will only load an SVG that
     carries no external references, which is exactly what the *SvgString functions
     produce. Drawn at 2x onto white — a transparent PNG pasted into a document
     with a dark background is unreadable, and every one of these diagrams is
     drawn in ink that assumes paper. */
  FF.exportPng = function (svgText, w, h, name) {
    var scale = 2;
    var img = new Image();
    img.onload = function () {
      var cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(w * scale));
      cv.height = Math.max(1, Math.round(h * scale));
      var c = cv.getContext('2d');
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, cv.width, cv.height);
      c.drawImage(img, 0, 0, cv.width, cv.height);
      if (cv.toBlob) cv.toBlob(function (b) { download(name, b); });
      else download(name, dataUrlToBlob(cv.toDataURL('image/png')));
    };
    img.onerror = function () { toast('PNG export failed — try Save SVG'); };
    img.src = 'data:image/svg+xml;base64,' +
              btoa(unescape(encodeURIComponent(svgText)));
  };

  function savePng() {
    FF.exportPng(FF.flowSvgString(E.svg),
                 Number(E.svg.dataset.w) || 800,
                 Number(E.svg.dataset.h) || 600,
                 'flowchart.png');
  }

  function dataUrlToBlob(u) {
    var parts = u.split(','), bin = atob(parts[1]);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: 'image/png' });
  }

  /* ====================================================================== */
  /* keyboard                                                                */
  /* ====================================================================== */

  function typing(t) {
    return t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' ||
                 t.tagName === 'SELECT' || t.isContentEditable);
  }

  function wireKeys() {
    window.addEventListener('keydown', function (e) {
      if (typing(e.target)) return;

      if (e.key === '1') { switchTab('code'); return; }
      if (e.key === '2') { switchTab('flow'); return; }
      if (e.key === '3') { switchTab('algo'); return; }
      if (e.key === '4') { switchTab('proj'); return; }

      if (S.tab !== 'flow') return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault(); removeSelected(); return;
      }
      if (e.altKey && e.key === 'ArrowUp')   { e.preventDefault(); nudge(-1); return; }
      if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); nudge(+1); return; }
      if (e.key === 'Escape') { select(null); return; }
      if (e.key === '+' || e.key === '=') { zoomAt(0, 0, 1.12); return; }
      if (e.key === '-') { zoomAt(0, 0, 1 / 1.12); return; }
      if (e.key === '0') { fit(); return; }
    });
  }

  /* ====================================================================== */
  /* the Code tab's own wiring                                               */
  /* ====================================================================== */

  function wireCode() {
    /* The coloured mirror. editor.js deliberately does not listen for 'input'
       itself — gutter() owns the repaint, so text changes cost one scan. */
    S.ed = FF.editor.attach({
      ta: E.code,
      layer: E.codeHl,
      mode: function () { return S.mode; },
      run: function () { runNow(false); }
    });

    Array.prototype.forEach.call(E.modes.querySelectorAll('.mode'), function (b) {
      b.addEventListener('click', function () { setMode(b.dataset.mode); });
    });

    $('btn-run').addEventListener('click', function () { runNow(false); });
    $('btn-step').addEventListener('click', function () { runNow(true); });

    $('btn-open').addEventListener('click', function () { E.filePick.click(); });
    E.filePick.addEventListener('change', function () {
      openFile(this.files && this.files[0]);
      this.value = '';                      // so the same file can be opened twice
    });
    $('btn-savecode').addEventListener('click', saveCode);

    $('btn-dock').addEventListener('click', function () {
      E.dock.classList.toggle('is-hidden');
    });

    Array.prototype.forEach.call(document.querySelectorAll('.dock-tab'), function (b) {
      b.addEventListener('click', function () { dockTab(b.dataset.dock); });
    });

    $('step-back').addEventListener('click', function () { setStep(S.step - 1); });
    $('step-next').addEventListener('click', function () { setStep(S.step + 1); });
    $('step-off').addEventListener('click', stepOff);
    E.stepRange.addEventListener('input', function () { setStep(Number(this.value)); });

    /* Dropping a file on the editor opens it. The textarea would otherwise
       insert the path as text, which is never what anyone meant. */
    E.code.addEventListener('dragover', function (e) {
      if (e.dataTransfer && e.dataTransfer.types &&
          Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) {
        e.preventDefault();
      }
    });
    E.code.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      e.preventDefault();
      openFile(f);
    });
  }

  /* ====================================================================== */
  /* boot                                                                    */
  /* ====================================================================== */

  function init() {
    E.code = $('code-input');      E.codeGutter = $('code-gutter');
    E.algo = $('algo-input');      E.algoGutter = $('algo-gutter');
    E.codeHl = $('code-hl');       E.codeHint = $('code-hint');
    E.algoHint = $('algo-hint');   E.modes = $('code-modes');
    E.dock = $('run-dock');        E.runOut = $('run-out');
    E.runIn = $('run-in');         E.runVars = $('run-vars');
    E.runRead = $('run-read');     E.runFoot = $('run-foot');
    E.pipOut = $('pip-out');       E.pipVars = $('pip-vars');
    E.stepRange = $('step-range'); E.stepAt = $('step-at');
    E.filePick = $('file-pick');
    E.svg = $('flow-svg');         E.canvas = $('canvas');
    E.status = $('status');        E.statusMsg = $('status-msg');
    E.statusSrc = $('status-src'); E.toast = $('toast');
    E.flowCount = $('flow-count'); E.zoomRead = $('zoom-read');
    E.flowAudit = $('flow-audit');
    E.palette = $('palette');
    E.inspectEmpty = $('inspect-empty');
    E.inspectForm = $('inspect-form');
    E.fText = $('f-text');   E.fType = $('f-type');   E.fSymbol = $('f-symbol');
    E.fUntilWrap = $('f-until-wrap');
    E.fSrcWrap = $('f-src-wrap');   E.fSrc = $('f-src');
    E.fUp = $('f-up');       E.fDown = $('f-down');
    E.fDup = $('f-dup');     E.fDel = $('f-del');
    E.fNewType = $('f-newtype');
    E.fBefore = $('f-before'); E.fAfter = $('f-after'); E.fInto = $('f-into');

    buildSelect(E.fType, FF.TYPE_LABELS);
    buildSelect(E.fNewType, FF.TYPE_LABELS.filter(function (p) {
      return p[0] !== 'start' && p[0] !== 'end';
    }));
    buildSymbolSelect(E.fSymbol);
    buildPalette();

    // examples
    FF.EXAMPLES.forEach(function (ex) {
      var o = document.createElement('option');
      o.value = ex.id; o.textContent = ex.name;
      $('examples').appendChild(o);
    });
    $('examples').addEventListener('change', function (e) {
      var ex = FF.EXAMPLES.filter(function (x) { return x.id === e.target.value; })[0];
      e.target.value = '';
      if (!ex) return;
      var want = S.mode, src;
      S.selectedId = null;
      S.fitted = false;

      if (want === 'pseudocode') {
        S.buf.pseudocode = ex.code;
        E.code.value = ex.code;
        fromText('code');
        // The Code tab is the origin, so give it the canonical text too.
        E.code.value = FF.genCode(S.program);
        S.buf.pseudocode = E.code.value;
        gutter(E.code, E.codeGutter);
      } else {
        /* The examples are written in pseudocode, but pseudocode is not
           necessarily the language you are reading. Bouncing back to it threw
           away the mode you had picked; translating the same program into that
           mode keeps it. genExport already writes real Python and JavaScript
           for the Download menu — this is that generator on the same IR. */
        try {
          src = FF.genExport(FF.parseCode(ex.code), want);
        } catch (err) {
          toast('Could not write ' + ex.name + ' as ' + MODE_LABEL[want]
                + ': ' + (err.message || err));
          return;
        }
        S.buf[want] = src;
        setMode(want, true);            // force: re-read the buffer we just set
      }

      // A whole new program is not an edit — reset the view rather than keeping
      // a zoom that was chosen for a diagram of a different size.
      if (S.tab === 'flow') { fit(); S.fitted = true; }
      clearRun();
      renderInspector();
      toast('Loaded: ' + ex.name
            + (want === 'pseudocode' ? '' : ' as ' + MODE_LABEL[want]));
    });

    // export
    FF.EXPORT_LANGS.forEach(function (l) {
      var o = document.createElement('option');
      o.value = l.id; o.textContent = l.label;
      $('export-lang').appendChild(o);
    });
    $('export-lang').addEventListener('change', function (e) {
      var lang = e.target.value;
      e.target.value = '';
      if (!lang) return;
      try {
        download('flowchart.' + EXT[lang], FF.genExport(S.program, lang));
      } catch (err) { toast('Export failed: ' + err.message); }
    });

    $('btn-copy').addEventListener('click', function () { copyText(activeText().text); });
    $('btn-save').addEventListener('click', function () {
      var a = activeText();
      download(a.name, a.text);          // the type follows the extension
    });
    $('btn-svg').addEventListener('click', function () {
      download('flowchart.svg', FF.flowSvgString(E.svg));
    });
    $('btn-png').addEventListener('click', savePng);

    $('zoom-in').addEventListener('click', function () { zoomAt(centerX(), centerY(), 1.15); });
    $('zoom-out').addEventListener('click', function () { zoomAt(centerX(), centerY(), 1 / 1.15); });
    $('zoom-fit').addEventListener('click', fit);
    $('zoom-reset').addEventListener('click', function () {
      S.view.zoom = 1; S.view.panX = 20; S.view.panY = 20;
      S.userView = true;
      apply();
    });

    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    });

    wireSideTabs();
    wireEditor(E.code, E.codeGutter, 'code');
    wireEditor(E.algo, E.algoGutter, 'algo');
    wireInspector();
    wireCanvas();
    wireKeys();
    wireCode();

    /* The Project tab hands a function it read out of a real file straight into
       the shared IR, so it arrives editable in all three views. */
    if (FF.explorer) {
      FF.explorer.init({
        status: status,
        toast: toast,
        open: function (program, label, path) {
          setProgram(program, 'import');
          S.srcPath = path || null;
          S.fitted = false;
          switchTab('flow');
          status('Imported ' + label + ' — ' + FF.count(S.program) + ' statements');
        }
      });
    }

    if (FF.ai) {
      FF.ai.init({
        status: status,
        toast: toast,
        switchTab: switchTab,
        openCode: function (code, label) {
          S.buf.pseudocode = code;
          setMode('pseudocode', true);
          S.fitted = false;
          switchTab('flow');
          status((label || 'AI generated') + ' — ' + FF.count(S.program) + ' statements');
          toast('Loaded verified flowchart into editor');
        }
      });
    }

    // first program
    var first = FF.EXAMPLES.filter(function (x) { return x.id === FF.DEFAULT_EXAMPLE; })[0]
             || FF.EXAMPLES[0];
    E.code.value = first.code;
    fromText('code');
    E.code.value = FF.genCode(S.program);
    S.buf.pseudocode = E.code.value;
    gutter(E.code, E.codeGutter);
    renderInspector();
    clearRun();
    switchTab('code');
    status('Ready — ' + FF.count(S.program) + ' statements');
  }

  function centerX() { return (Number(E.svg.dataset.vw) || 800) / 2; }
  function centerY() { return (Number(E.svg.dataset.vh) || 600) / 2; }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else init();

})(window.FF);
