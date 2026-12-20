/* dropdown.js — an in-page list for every <select> in the app.
 *
 * The list a native <select> opens is drawn by the browser outside the page.
 * It takes its colour from the control's own background-color, it ignores most
 * of what CSS asks of an <option>, and which parts it ignores moves with the
 * browser and the version. On a dark theme the failure mode is a white box
 * with one readable row. Worse, from in here it cannot be looked at: a
 * screenshot of the page does not contain it, so there is no way to check.
 *
 * So this replaces it. Every <select> stays exactly where it is and stays the
 * value: it draws the closed pill, it holds the options, it fires change. All
 * this does is swallow the gesture that would open the browser's list and put
 * a plain <div> in its place — which obeys the theme, and which can be seen.
 *
 * Nothing else in the app has to know. Options injected later are read at open
 * time rather than mirrored, so there is no rebuild hook to forget; .value,
 * .selectedIndex, change listeners and :disabled all keep working because the
 * element they belong to is never touched.
 */
(function (FF) {
  'use strict';

  var live = null;  // the one list that can be open: {sel, pop, items, at}
  var seq = 0;      // ids for aria-activedescendant; only unique while up

  /* Children in document order, so an <optgroup> arrives as a heading followed
     by its own options instead of being flattened into the rest. */
  function scan(sel) {
    var out = [], kids = sel.children, gk, i, j, k;
    for (i = 0; i < kids.length; i++) {
      k = kids[i];
      if (k.tagName === 'OPTGROUP') {
        out.push({ head: k.label });
        gk = k.children;
        for (j = 0; j < gk.length; j++) {
          if (gk[j].tagName === 'OPTION') out.push({ opt: gk[j], sub: true });
        }
      } else if (k.tagName === 'OPTION') {
        out.push({ opt: k });
      }
    }
    return out;
  }

  function build(sel) {
    var pop = document.createElement('div'), items = [];
    var rows = scan(sel), cls, o, r, i;
    pop.className = 'dd-pop';
    pop.id = 'dd-pop-' + (++seq);
    pop.setAttribute('role', 'listbox');
    if (sel.multiple) pop.setAttribute('aria-multiselectable', 'false');

    for (i = 0; i < rows.length; i++) {
      if (rows[i].head !== undefined) {
        r = document.createElement('div');
        r.className = 'dd-head';
        r.textContent = rows[i].head;
        pop.appendChild(r);
        continue;
      }
      o = rows[i].opt;
      cls = 'dd-row';
      if (rows[i].sub) cls += ' is-sub';
      if (o.value === '') cls += ' is-ph';
      if (o.selected) cls += ' is-on';
      r = document.createElement('div');
      r.className = cls;
      r.id = 'dd-r' + seq + '-' + i;
      r.setAttribute('role', 'option');
      r.setAttribute('aria-selected', o.selected ? 'true' : 'false');
      if (o.disabled) r.setAttribute('aria-disabled', 'true');
      r.textContent = o.textContent;
      r.__opt = o;
      items.push(r);
      pop.appendChild(r);
    }

    /* Pressing inside the list must not move focus, or the select's own blur
       would tear the list down before the click that picks a row arrives. */
    pop.addEventListener('mousedown', function (e) { e.preventDefault(); });
    pop.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== pop && t.className.indexOf('dd-row') < 0) t = t.parentNode;
      if (t && t !== pop) commit(t);
    });

    return { pop: pop, items: items };
  }

  /* Fixed coordinates taken from the control's rect. The list lives in <body>
     because the bar and the panes clip their overflow, and a list that opens
     downward out of the bar would be cut in half by it. */
  function place(sel, pop) {
    var r = sel.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var gap = 6, edge = 8;
    var below = vh - r.bottom - gap - edge, above = r.top - gap - edge;

    pop.style.minWidth = Math.round(r.width) + 'px';
    pop.style.maxWidth = Math.max(160, vw - 2 * edge) + 'px';

    /* Flip up only when down is genuinely cramped and up is roomier — pinning
       the flipped case with bottom instead of top means never measuring the
       list's height, which it does not have yet. */
    if (below < 150 && above > below) {
      pop.style.top = '';
      pop.style.bottom = Math.round(vh - r.top + gap) + 'px';
      pop.style.maxHeight = Math.round(above) + 'px';
    } else {
      pop.style.bottom = '';
      pop.style.top = Math.round(r.bottom + gap) + 'px';
      pop.style.maxHeight = Math.round(Math.max(120, below)) + 'px';
    }
    /* offsetWidth needs it laid out, so this reads after the sizing above. */
    pop.style.left = Math.round(Math.max(edge,
      Math.min(r.left, vw - pop.offsetWidth - edge))) + 'px';
  }

  function keep(r) {
    var pop = live.pop, t = r.offsetTop, b = t + r.offsetHeight;
    if (t < pop.scrollTop) pop.scrollTop = t - 6;
    else if (b > pop.scrollTop + pop.clientHeight) {
      pop.scrollTop = b - pop.clientHeight + 6;
    }
  }

  function mark(i, scroll) {
    var items = live.items, n = items.length, r;
    if (!n) return;
    i = (i + n) % n;
    if (live.at >= 0 && items[live.at]) items[live.at].className =
      items[live.at].className.replace(' is-at', '');
    live.at = i;
    r = items[i];
    r.className += ' is-at';
    live.sel.setAttribute('aria-activedescendant', r.id);
    if (scroll) keep(r);
  }

  function step(dir) {
    var n = live.items.length, i = live.at, guard;
    for (guard = 0; guard < n; guard++) {
      i = (i + dir + n) % n;
      if (!live.items[i].__opt.disabled) { mark(i, true); return; }
    }
  }

  function close() {
    if (!live) return;
    var l = live;
    live = null;
    if (l.pop.parentNode) l.pop.parentNode.removeChild(l.pop);
    l.sel.setAttribute('aria-expanded', 'false');
    l.sel.removeAttribute('aria-activedescendant');
    l.sel.removeAttribute('aria-controls');
  }

  function commit(row) {
    var sel = live.sel, o = row.__opt;
    if (o.disabled) return;
    close();
    /* selectedIndex, not .value: two options may legally share a value, and
       assigning the value would silently land on the first of them. */
    if (sel.selectedIndex !== o.index) {
      sel.selectedIndex = o.index;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    sel.focus();
  }

  function open(sel) {
    var d, cur = -1, i;
    close();
    d = build(sel);
    document.body.appendChild(d.pop);
    place(sel, d.pop);
    live = { sel: sel, pop: d.pop, items: d.items, at: -1 };
    sel.setAttribute('aria-expanded', 'true');
    sel.setAttribute('aria-controls', d.pop.id);
    for (i = 0; i < d.items.length; i++) if (d.items[i].__opt.selected) cur = i;
    mark(cur < 0 ? 0 : cur, true);
  }

  function attach(sel) {
    if (sel.__dd) return;
    sel.__dd = true;
    sel.setAttribute('aria-expanded', 'false');

    sel.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || sel.disabled) return;
      /* The only thing that stops the browser opening its own list. It also
         cancels the focus the press would have given, hence focus() below. */
      e.preventDefault();
      if (live && live.sel === sel) { close(); return; }
      /* preventScroll matters: focusing a control the inspector has partly
         scrolled out of view would scroll it into view, and the scroll event
         that follows arrives after open() and tears the list straight back
         down. A browser that ignores the option just behaves as it used to. */
      sel.focus({ preventScroll: true });
      open(sel);
    });

    sel.addEventListener('keydown', function (e) {
      var k = e.key;
      if (live && live.sel === sel) {
        if (k === 'ArrowDown') { e.preventDefault(); step(1); }
        else if (k === 'ArrowUp') { e.preventDefault(); step(-1); }
        else if (k === 'Home') { e.preventDefault(); mark(0, true); }
        else if (k === 'End') { e.preventDefault(); mark(live.items.length - 1, true); }
        else if (k === 'Enter' || k === ' ') { e.preventDefault(); commit(live.items[live.at]); }
        else if (k === 'Escape') { e.preventDefault(); close(); }
        else if (k === 'Tab') close();
        return;
      }
      /* Closed. These are the keys that would have opened the native list;
         plain letters are left alone, so its typeahead still works. */
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') {
        if (sel.disabled) return;
        e.preventDefault();
        open(sel);
      }
    });

    sel.addEventListener('blur', function () {
      if (live && live.sel === sel) close();
    });
  }

  function init(root) {
    var all = (root || document).getElementsByTagName('select'), i;
    for (i = 0; i < all.length; i++) attach(all[i]);
  }

  /* A control can move out from under its list: a pane scrolls, the window
     resizes, the browser scrolls a half-visible control into view when it takes
     focus. The list follows it rather than vanishing — which is what a menu is
     expected to do, and it means the one gesture that opens the list cannot
     also be the thing that closes it. Off screen entirely, it closes. */
  function follow() {
    if (!live) return;
    var r = live.sel.getBoundingClientRect();
    if (!live.sel.offsetParent || r.bottom < 0 || r.top > window.innerHeight) {
      close();
      return;
    }
    place(live.sel, live.pop);
  }

  /* Capture, because a pane scrolls without the event ever reaching window —
     and the list's own scrolling has to be exempt from it. */
  document.addEventListener('mousedown', function (e) {
    if (live && e.target !== live.sel && !live.pop.contains(e.target)) close();
  }, true);
  document.addEventListener('scroll', function (e) {
    if (live && !live.pop.contains(e.target)) follow();
  }, true);
  window.addEventListener('resize', follow);

  FF.dropdown = { init: init, close: close };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { init(); });
  } else {
    init();
  }
})(window.FF = window.FF || {});
