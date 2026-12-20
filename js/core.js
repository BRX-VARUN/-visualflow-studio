/* ==========================================================================
   core.js — the single source of truth
   --------------------------------------------------------------------------
   Everything in this app is a projection of one IR (intermediate
   representation). Code, Flowchart and Algorithm are three VIEWS of the same
   tree. Editing any view parses back into this tree, and the other two
   re-render from it. That is what makes the round-trip bidirectional instead
   of three formats trying to sync pairwise.

   IR shape
   --------
   A program is an array of statements. Every statement has:
     id      unique string (stable across re-renders so selection survives)
     type    SEMANTICS — drives layout & code generation
     symbol  APPEARANCE — drives which flowchart shape is drawn
     text    the payload (expression, condition, message...)

   Splitting `type` from `symbol` is the trick that gives us the full symbol
   set without inventing new semantics: `@database load users` is still a
   plain process to the code generator, it just draws as a cylinder.
   ========================================================================== */

var FF = window.FF || {};
window.FF = FF;

/* ---------- statement types (semantics) ---------------------------------- */
FF.TYPES = {
  START:    'start',
  END:      'end',
  PROCESS:  'process',
  INPUT:    'input',
  OUTPUT:   'output',
  CALL:     'call',
  IF:       'if',
  WHILE:    'while',
  FOR:      'for',
  DOWHILE:  'dowhile',
  RETURN:   'return',
  BREAK:    'break',
  CONTINUE: 'continue',
  COMMENT:  'comment'
};

/* Types that own child blocks, and the property names of those blocks. */
FF.BLOCK_KEYS = {
  'if':      ['then', 'else'],
  'while':   ['body'],
  'for':     ['body'],
  'dowhile': ['body']
};

/* ---------- the complete flowchart symbol set ---------------------------- */
/* group -> used to section the palette in the UI.
   aspect -> hint for shapes that need extra room (diamonds/hexagons).        */
FF.SYMBOLS = {
  /* --- terminators & flow --- */
  terminator:       { label: 'Terminator (Start / End)', group: 'Core',      aspect: 'stadium' },
  process:          { label: 'Process',                  group: 'Core' },
  decision:         { label: 'Decision',                 group: 'Core',      aspect: 'wide' },
  data:             { label: 'Data (Input / Output)',    group: 'Core' },
  subroutine:       { label: 'Predefined Process',       group: 'Core' },
  preparation:      { label: 'Preparation / Loop Init',  group: 'Core',      aspect: 'wide' },

  /* --- input / output --- */
  manual_input:     { label: 'Manual Input',             group: 'Input / Output' },
  manual_operation: { label: 'Manual Operation',         group: 'Input / Output' },
  display:          { label: 'Display',                  group: 'Input / Output' },
  document:         { label: 'Document',                 group: 'Input / Output' },
  multidocument:    { label: 'Multi-Document',           group: 'Input / Output' },
  card:             { label: 'Card',                     group: 'Input / Output' },
  punched_tape:     { label: 'Punched Tape',             group: 'Input / Output' },

  /* --- storage --- */
  database:         { label: 'Database',                 group: 'Storage' },
  direct_access:    { label: 'Direct Access Storage',    group: 'Storage' },
  internal_storage: { label: 'Internal Storage',         group: 'Storage' },
  stored_data:      { label: 'Stored Data',              group: 'Storage' },
  manual_file:      { label: 'Manual File',              group: 'Storage' },

  /* --- connectors & junctions --- */
  connector:        { label: 'On-page Connector',        group: 'Connectors', aspect: 'circle' },
  offpage:          { label: 'Off-page Connector',       group: 'Connectors' },
  merge:            { label: 'Merge',                    group: 'Connectors', aspect: 'small' },
  extract:          { label: 'Extract',                  group: 'Connectors', aspect: 'small' },
  or:               { label: 'Or',                       group: 'Connectors', aspect: 'circle' },
  summing:          { label: 'Summing Junction',         group: 'Connectors', aspect: 'circle' },

  /* --- specialised processing --- */
  collate:          { label: 'Collate',                  group: 'Processing', aspect: 'small' },
  sort:             { label: 'Sort',                     group: 'Processing', aspect: 'wide' },
  loop_limit:       { label: 'Loop Limit',               group: 'Processing' },
  delay:            { label: 'Delay',                    group: 'Processing' },
  alternate:        { label: 'Alternate Process',        group: 'Processing' },

  /* --- annotation --- */
  annotation:       { label: 'Annotation / Comment',     group: 'Annotation' }
};

/* Default shape for each statement type. */
FF.DEFAULT_SYMBOL = {
  start:    'terminator',
  end:      'terminator',
  process:  'process',
  input:    'data',
  output:   'data',
  call:     'subroutine',
  'if':     'decision',
  'while':  'decision',
  'for':    'preparation',
  dowhile:  'decision',
  'return': 'terminator',
  'break':  'connector',
  'continue': 'connector',
  comment:  'annotation'
};

/* ---------- ids ---------------------------------------------------------- */
var _idSeq = 0;
FF.nextId = function () { return 'n' + (++_idSeq); };

/* ---------- construction ------------------------------------------------ */
FF.node = function (type, text, symbol) {
  var n = {
    id: FF.nextId(),
    type: type,
    text: text == null ? '' : String(text),
    symbol: symbol || FF.DEFAULT_SYMBOL[type] || 'process'
  };
  var keys = FF.BLOCK_KEYS[type];
  if (keys) keys.forEach(function (k) { n[k] = []; });
  return n;
};

/* ---------- traversal --------------------------------------------------- */

/* Depth-first walk. fn(node, parentArray, index, depth). */
FF.walk = function (block, fn, depth) {
  depth = depth || 0;
  for (var i = 0; i < block.length; i++) {
    var n = block[i];
    if (fn(n, block, i, depth) === false) return false;
    var keys = FF.BLOCK_KEYS[n.type];
    if (keys) {
      for (var k = 0; k < keys.length; k++) {
        if (FF.walk(n[keys[k]] || [], fn, depth + 1) === false) return false;
      }
    }
  }
  return true;
};

/* Find a node by id. Returns {node, block, index} or null. */
FF.find = function (program, id) {
  var hit = null;
  FF.walk(program, function (n, block, i) {
    if (n.id === id) { hit = { node: n, block: block, index: i }; return false; }
  });
  return hit;
};

FF.count = function (program) {
  var c = 0;
  FF.walk(program, function () { c++; });
  return c;
};

/* Remove a node by id. Returns true if removed. */
FF.remove = function (program, id) {
  var hit = FF.find(program, id);
  if (!hit) return false;
  hit.block.splice(hit.index, 1);
  return true;
};

/* Insert `node` relative to `id`. where = 'before' | 'after' | 'into'.
   'into' appends to the first child block (used for if/while/for bodies). */
FF.insert = function (program, id, node, where) {
  if (!id) { program.push(node); return true; }
  var hit = FF.find(program, id);
  if (!hit) { program.push(node); return true; }
  if (where === 'into') {
    var keys = FF.BLOCK_KEYS[hit.node.type];
    if (keys) { hit.node[keys[0]].push(node); return true; }
    where = 'after';
  }
  hit.block.splice(where === 'before' ? hit.index : hit.index + 1, 0, node);
  return true;
};

/* Move a node up/down within its own block. dir = -1 | +1 */
FF.move = function (program, id, dir) {
  var hit = FF.find(program, id);
  if (!hit) return false;
  var j = hit.index + dir;
  if (j < 0 || j >= hit.block.length) return false;
  var tmp = hit.block[hit.index];
  hit.block[hit.index] = hit.block[j];
  hit.block[j] = tmp;
  return true;
};

/* Deep clone that mints fresh ids (used for duplicate). */
FF.clone = function (node) {
  var copy = { id: FF.nextId(), type: node.type, text: node.text, symbol: node.symbol };
  var keys = FF.BLOCK_KEYS[node.type];
  if (keys) keys.forEach(function (k) {
    copy[k] = (node[k] || []).map(FF.clone);
  });
  return copy;
};

/* ---------- normalisation ----------------------------------------------- */
/* Guarantee one leading start, and a closing terminator, so the flowchart
   always reads as a closed diagram no matter what the user typed. */
FF.normalize = function (program) {
  function blockTerminates(block) {
    if (!block || !block.length) return false;
    var last = block[block.length - 1];
    if (last.type === 'return' || last.type === 'end' || last.type === 'break' || last.type === 'continue') return true;
    if (last.type === 'if') {
      return blockTerminates(last.then) && blockTerminates(last['else']);
    }
    return false;
  }

  var out = program.filter(function (n) {
    return !(n.type === 'start' || n.type === 'end');
  });
  // Preserve any custom label the user gave the terminators.
  var oldStart = program.find(function (n) { return n.type === 'start'; });
  var oldEnd   = program.find(function (n) { return n.type === 'end'; });
  var start = FF.node('start', (oldStart && oldStart.text) || 'Start');
  var end   = FF.node('end',   (oldEnd   && oldEnd.text)   || 'End');
  if (oldStart) { start.symbol = oldStart.symbol; start.id = oldStart.id; start.srcLine = oldStart.srcLine; if (oldStart.evidence) start.evidence = oldStart.evidence; }
  if (oldEnd)   { end.symbol   = oldEnd.symbol;   end.id   = oldEnd.id;   end.srcLine   = oldEnd.srcLine;   if (oldEnd.evidence)   end.evidence   = oldEnd.evidence; }

  var res = [start].concat(out);
  var last = res[res.length - 1];
  // Trailing `Return` or an `If/Else` whose both branches terminate already
  // closes every path with a terminator shape, so don't bolt an unreachable `End`
  // onto it — unless the user explicitly wrote one.
  if (oldEnd || !last || !(last.type === 'return' || (last.type === 'if' && blockTerminates([last])))) {
    res.push(end);
  }
  return res;
};

/* Structural edits made in the flowchart can leave a block empty, which the
   text grammar can't express (`If x:` with nothing under it). Seed a
   placeholder so every view stays parseable. */
FF.patchBlocks = function (program) {
  var patched = 0;
  FF.walk(program, function (n) {
    if (n.type === 'if') {
      if (!(n.then || []).length && !(n['else'] || []).length) {
        n.then = [FF.node('process', 'do something')];
        patched++;
      }
    } else if (FF.BLOCK_KEYS[n.type]) {
      if (!(n.body || []).length) {
        n.body = [FF.node('process', 'do something')];
        patched++;
      }
    }
    if ((n.type === 'if' || n.type === 'while' || n.type === 'dowhile' ||
         n.type === 'for') && !String(n.text || '').trim()) {
      n.text = n.type === 'for' ? 'i = 1 to n' : 'condition';
      patched++;
    }
  });
  return patched;
};

/* ---------- UI labels ---------------------------------------------------- */
/* Human wording for the `type` picker. Order is the order shown. */
FF.TYPE_LABELS = [
  ['process',  'Process / assignment'],
  ['input',    'Input'],
  ['output',   'Output'],
  ['if',       'Decision (if / else)'],
  ['while',    'While loop'],
  ['for',      'For loop'],
  ['dowhile',  'Do … while loop'],
  ['call',     'Call subroutine'],
  ['return',   'Return'],
  ['break',    'Break'],
  ['continue', 'Continue'],
  ['comment',  'Comment'],
  ['start',    'Start'],
  ['end',      'End']
];

/* Sensible starting text for a freshly inserted statement. */
FF.PLACEHOLDER = {
  process: 'do something',
  input:   'value',
  output:  'result',
  'if':    'condition',
  'while': 'condition',
  dowhile: 'condition',
  'for':   'i = 1 to n',
  call:    'doSomething()',
  'return': '',
  'break': '',
  'continue': '',
  comment: 'note',
  start:   'Start',
  end:     'End'
};

/* ---------- text helpers ------------------------------------------------ */
/* A path out of an archive, a drop or a file picker, made safe to key a model
   and label a tree with. ZIP entry names are whatever the author of the archive
   typed: the spec says relative, forward-slashed names and nothing enforces it,
   so an archive may carry `../../.ssh/authorized_keys` or `C:\Windows\x`.
   Nothing here is ever written to disk, so the exposure is a poisoned model and
   a confused common-root rather than a clobbered file — but a `..` segment is
   never a real name, so it is refused outright instead of quietly reshaped into
   something that looks legitimate. '' means unusable; the caller reports it. */
FF.safePath = function (p) {
  var s = String(p == null ? '' : p).replace(/\\/g, '/');
  if (/[\u0000-\u001f\u007f]/.test(s)) return '';   // NUL and friends: never a name
  s = s.replace(/^[A-Za-z]:/, '').replace(/^\/+/, '');   // drive letter, then root
  var parts = s.split('/'), out = [], i;
  for (i = 0; i < parts.length; i++) {
    if (parts[i] === '' || parts[i] === '.') continue;    // `a//b`, `./a`
    if (parts[i] === '..') return '';                     // an escape attempt
    out.push(parts[i]);
  }
  return out.join('/');
};

FF.escapeHtml = function (s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};

/* ---- saving a file ------------------------------------------------------- */
/* Part 11. Two copies of this existed — one in app.js, one in the project
   explorer — and they had already drifted: one revoked the URL after 1.5s, the
   other after 4s, and only one of them removed the anchor. Every download in the
   app comes through here now. The caller says what happened, because "Saved" is
   a toast in one tab and a status line in the other.

   MIME is derived from the extension rather than passed at every call site: the
   name and the type are two statements about one file, and the way they come
   apart is a .svg served as text/plain that the browser then opens as a page. */
var MIME = {
  svg: 'image/svg+xml', png: 'image/png', json: 'application/json',
  html: 'text/html;charset=utf-8', csv: 'text/csv;charset=utf-8'
};

FF.download = function (name, data, mime) {
  var ext = String(name).split('.').pop().toLowerCase();
  var type = mime || MIME[ext] || 'text/plain;charset=utf-8';
  var blob = (typeof Blob !== 'undefined' && data instanceof Blob)
    ? data : new Blob([data], { type: type });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = name;
  /* Firefox will not follow a click on an anchor that is not in the document. */
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
  return name;
};

/* Wrap a string into at most `max`-char lines, breaking on spaces when it can. */
FF.wrapText = function (text, max) {
  max = max || 26;
  text = String(text == null ? '' : text).trim();
  if (!text) return [''];
  if (text.length <= max) return [text];
  var words = text.split(/\s+/), lines = [], cur = '';
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    if (!cur) {
      cur = w;
    } else if ((cur + ' ' + w).length <= max) {
      cur += ' ' + w;
    } else {
      lines.push(cur); cur = w;
    }
    // A single word longer than max: hard-split it.
    while (cur.length > max) {
      lines.push(cur.slice(0, max));
      cur = cur.slice(max);
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
};
