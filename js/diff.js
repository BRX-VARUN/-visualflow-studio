/* ==========================================================================
   diff.js — Diagram diff/comparison between versions
   --------------------------------------------------------------------------
   Compares two diagram models (DFD, ER, Sequence, State Machine, Flowchart)
   and produces a structured diff with added/removed/modified elements.
   Can render side-by-side or unified view with change highlighting.
   ========================================================================== */

(function (FF) {
  'use strict';

  /* ---------- generic diff utilities -------------------------------------- */

  function diffArrays(oldArr, newArr, keyFn, equalFn) {
    var oldMap = new Map(oldArr.map(function (x) { return [keyFn(x), x]; }));
    var newMap = new Map(newArr.map(function (x) { return [keyFn(x), x]; }));
    var allKeys = new Set([].concat(Array.from(oldMap.keys()), Array.from(newMap.keys())));

    var added = [], removed = [], modified = [], unchanged = [];

    allKeys.forEach(function (k) {
      var o = oldMap.get(k);
      var n = newMap.get(k);
      if (!o) added.push(n);
      else if (!n) removed.push(o);
      else if (!equalFn(o, n)) modified.push({ old: o, new: n });
      else unchanged.push(n);
    });

    return { added: added, removed: removed, modified: modified, unchanged: unchanged };
  }

  function shallowEqual(a, b) {
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every(function (k) { return a[k] === b[k]; });
  }

  /* ---------- DFD diff ---------------------------------------------------- */

  FF.diffDFD = function (oldModel, newModel) {
    var nodes = diffArrays(
      oldModel.nodes || [], newModel.nodes || [],
      function (n) { return n.id; },
      function (a, b) { return shallowEqual(a, b); }
    );
    var flows = diffArrays(
      oldModel.flows || [], newModel.flows || [],
      function (f) { return f.from + '>' + f.to + '|' + f.label; },
      function (a, b) { return shallowEqual(a, b); }
    );
    return {
      level: newModel.level,
      nodes: nodes,
      flows: flows,
      summary: {
        nodesAdded: nodes.added.length,
        nodesRemoved: nodes.removed.length,
        nodesModified: nodes.modified.length,
        flowsAdded: flows.added.length,
        flowsRemoved: flows.removed.length,
        flowsModified: flows.modified.length
      }
    };
  };

  /* ---------- ER diff ----------------------------------------------------- */

  FF.diffER = function (oldModel, newModel) {
    var nodes = diffArrays(
      oldModel.nodes || [], newModel.nodes || [],
      function (n) { return n.id; },
      function (a, b) { return shallowEqual(a, b); }
    );
    var links = diffArrays(
      oldModel.links || [], newModel.links || [],
      function (l) { return l.from + '>' + l.to + '|' + l.kind; },
      function (a, b) { return shallowEqual(a, b); }
    );
    return {
      view: newModel.view,
      nodes: nodes,
      links: links,
      summary: {
        entitiesAdded: nodes.added.length,
        entitiesRemoved: nodes.removed.length,
        entitiesModified: nodes.modified.length,
        relationshipsAdded: links.added.length,
        relationshipsRemoved: links.removed.length,
        relationshipsModified: links.modified.length
      }
    };
  };

  /* ---------- Sequence diagram diff --------------------------------------- */

  FF.diffSequence = function (oldModel, newModel) {
    var lifelines = diffArrays(
      oldModel.lifelines || [], newModel.lifelines || [],
      function (l) { return l.id; },
      function (a, b) { return shallowEqual(a, b); }
    );
    var messages = diffArrays(
      oldModel.messages || [], newModel.messages || [],
      function (m) { return m.sender + '>' + m.receiver + '|' + m.label; },
      function (a, b) { return shallowEqual(a, b); }
    );
    return {
      lifelines: lifelines,
      messages: messages,
      summary: {
        lifelinesAdded: lifelines.added.length,
        lifelinesRemoved: lifelines.removed.length,
        lifelinesModified: lifelines.modified.length,
        messagesAdded: messages.added.length,
        messagesRemoved: messages.removed.length,
        messagesModified: messages.modified.length
      }
    };
  };

  /* ---------- State Machine diff ------------------------------------------ */

  FF.diffStateMachine = function (oldModel, newModel) {
    var machines = diffArrays(
      oldModel.machines || [], newModel.machines || [],
      function (m) { return m.id; },
      function (a, b) { return shallowEqual(a, b); }
    );

    /* Recursively diff states and transitions within matching machines */
    machines.modified = machines.modified.map(function (pair) {
      var states = diffArrays(
        pair.old.states || [], pair.new.states || [],
        function (s) { return s.id; },
        function (a, b) { return shallowEqual(a, b); }
      );
      var transitions = diffArrays(
        pair.old.transitions || [], pair.new.transitions || [],
        function (t) { return t.from + '>' + t.to + '|' + t.event; },
        function (a, b) { return shallowEqual(a, b); }
      );
      return {
        old: pair.old,
        new: pair.new,
        states: states,
        transitions: transitions
      };
    });

    var totalStatesAdded = 0, totalStatesRemoved = 0, totalStatesModified = 0;
    var totalTransAdded = 0, totalTransRemoved = 0, totalTransModified = 0;
    machines.added.forEach(function (m) {
      totalStatesAdded += m.states.length;
      totalTransAdded += m.transitions.length;
    });
    machines.removed.forEach(function (m) {
      totalStatesRemoved += m.states.length;
      totalTransRemoved += m.transitions.length;
    });
    machines.modified.forEach(function (m) {
      totalStatesAdded += m.states.added.length;
      totalStatesRemoved += m.states.removed.length;
      totalStatesModified += m.states.modified.length;
      totalTransAdded += m.transitions.added.length;
      totalTransRemoved += m.transitions.removed.length;
      totalTransModified += m.transitions.modified.length;
    });

    return {
      machines: machines,
      summary: {
        machinesAdded: machines.added.length,
        machinesRemoved: machines.removed.length,
        machinesModified: machines.modified.length,
        statesAdded: totalStatesAdded,
        statesRemoved: totalStatesRemoved,
        statesModified: totalStatesModified,
        transitionsAdded: totalTransAdded,
        transitionsRemoved: totalTransRemoved,
        transitionsModified: totalTransModified
      }
    };
  };

  /* ---------- Flowchart diff ---------------------------------------------- */

  FF.diffFlowchart = function (oldProg, newProg) {
    var nodes = diffArrays(
      oldProg || [], newProg || [],
      function (n) { return n.id; },
      function (a, b) { return shallowEqual(a, b); }
    );
    return {
      nodes: nodes,
      summary: {
        nodesAdded: nodes.added.length,
        nodesRemoved: nodes.removed.length,
        nodesModified: nodes.modified.length
      }
    };
  };

  /* ---------- Unified diff renderer --------------------------------------- */

  FF.renderDiff = function (diff, type) {
    var lines = [];
    lines.push('## Diagram Diff (' + type.toUpperCase() + ')');
    lines.push('');

    var summary = diff.summary;
    if (summary) {
      lines.push('### Summary');
      Object.keys(summary).forEach(function (k) {
        if (summary[k] > 0) lines.push('- **' + k + '**: ' + summary[k]);
      });
      lines.push('');
    }

    function renderSection(title, items, getLabel, getDetails) {
      if (!items || !items.length) return;
      lines.push('### ' + title + ' (' + items.length + ')');
      items.forEach(function (item) {
        lines.push('- ' + getLabel(item));
        if (getDetails) {
          var details = getDetails(item);
          if (details) lines.push('  - ' + details);
        }
      });
      lines.push('');
    }

    if (type === 'dfd') {
      renderSection('Added Nodes', diff.nodes.added, function (n) { return n.label + ' (' + n.kind + ')'; });
      renderSection('Removed Nodes', diff.nodes.removed, function (n) { return n.label + ' (' + n.kind + ')'; });
      renderSection('Modified Nodes', diff.nodes.modified, function (m) { return m.new.label; }, function (m) {
        var changes = [];
        Object.keys(m.new).forEach(function (k) {
          if (m.old[k] !== m.new[k]) changes.push(k + ': ' + m.old[k] + ' → ' + m.new[k]);
        });
        return changes.join(', ');
      });
      renderSection('Added Flows', diff.flows.added, function (f) { return f.from + ' → ' + f.to + ' (' + f.label + ')'; });
      renderSection('Removed Flows', diff.flows.removed, function (f) { return f.from + ' → ' + f.to; });
      renderSection('Modified Flows', diff.flows.modified, function (m) { return m.new.from + ' → ' + m.new.to; });
    } else if (type === 'er') {
      renderSection('Added Entities', diff.nodes.added, function (n) { return n.name; });
      renderSection('Removed Entities', diff.nodes.removed, function (n) { return n.name; });
      renderSection('Modified Entities', diff.nodes.modified, function (m) { return m.new.name; });
      renderSection('Added Relationships', diff.links.added, function (l) { return l.from + ' ' + l.kind + ' ' + l.to; });
      renderSection('Removed Relationships', diff.links.removed, function (l) { return l.from + ' ' + l.kind + ' ' + l.to; });
      renderSection('Modified Relationships', diff.links.modified, function (m) { return m.new.from + ' ' + m.new.kind + ' ' + m.new.to; });
    } else if (type === 'sequence') {
      renderSection('Added Lifelines', diff.lifelines.added, function (l) { return l.name + ' (' + l.type + ')'; });
      renderSection('Removed Lifelines', diff.lifelines.removed, function (l) { return l.name; });
      renderSection('Modified Lifelines', diff.lifelines.modified, function (m) { return m.new.name; });
      renderSection('Added Messages', diff.messages.added, function (m) { return m.sender + ' → ' + m.receiver + ': ' + m.label; });
      renderSection('Removed Messages', diff.messages.removed, function (m) { return m.sender + ' → ' + m.receiver; });
      renderSection('Modified Messages', diff.messages.modified, function (m) { return m.new.sender + ' → ' + m.new.receiver + ': ' + m.new.label; });
    } else if (type === 'stm') {
      renderSection('Added Machines', diff.machines.added, function (m) { return m.name + ' (' + m.type + ')'; });
      renderSection('Removed Machines', diff.machines.removed, function (m) { return m.name; });
      diff.machines.modified.forEach(function (m) {
        lines.push('### Modified Machine: ' + m.new.name);
        renderSection('  Added States', m.states.added, function (s) { return s.name; });
        renderSection('  Removed States', m.states.removed, function (s) { return s.name; });
        renderSection('  Modified States', m.states.modified, function (ms) { return ms.new.name; });
        renderSection('  Added Transitions', m.transitions.added, function (t) { return t.from + ' → ' + t.to + ' [' + t.event + ']'; });
        renderSection('  Removed Transitions', m.transitions.removed, function (t) { return t.from + ' → ' + t.to; });
        renderSection('  Modified Transitions', m.transitions.modified, function (mt) { return mt.new.from + ' → ' + mt.new.to + ' [' + mt.new.event + ']'; });
      });
    } else if (type === 'flowchart') {
      renderSection('Added Nodes', diff.nodes.added, function (n) { return n.text + ' (' + n.type + ')'; });
      renderSection('Removed Nodes', diff.nodes.removed, function (n) { return n.text + ' (' + n.type + ')'; });
      renderSection('Modified Nodes', diff.nodes.modified, function (m) {
        return m.new.text + ' (' + m.new.type + ')';
      }, function (m) {
        var changes = [];
        Object.keys(m.new).forEach(function (k) {
          if (m.old[k] !== m.new[k]) changes.push(k + ': ' + m.old[k] + ' → ' + m.new[k]);
        });
        return changes.join(', ');
      });
    }

    return lines.join('\n');
  };

  /* ---------- Side-by-side HTML renderer ---------------------------------- */

  FF.renderDiffHTML = function (diff, type) {
    var md = FF.renderDiff(diff, type);
    var html = '<div class="diff-report">';

    /* Simple markdown to HTML for our subset */
    html += md.replace(/^### (.+)$/gm, '<h4>$1</h4>')
              .replace(/^## (.+)$/gm, '<h3>$1</h3>')
              .replace(/^\- (.+)$/gm, '<div class="diff-item">$1</div>')
              .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
              .replace(/`(.+?)`/g, '<code>$1</code>')
              .replace(/\n/g, '<br>');

    html += '</div>';
    return html;
  };

})(window.FF = window.FF || {});