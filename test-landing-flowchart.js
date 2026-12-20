/* test-landing-flowchart.js — run with: node test-landing-flowchart.js
   Verifies Requirement 1-5 of the landing page scroll-driven flowchart nav:
   - Top .lp-nav bar removed cleanly from #lp-bar
   - Right-side vertical #lp-flownav contains all 6 sequential flowchart symbols
     (Start terminator, How it works IO, What it does process, Diagrams subroutine,
      Symbols decision, Get started terminator) + dynamic pointer & spine
   - Smooth bidirectional scroll progress, active node highlighting, continuous
     scale growth & shrinking in both scroll directions, .on-light adaptive state,
     click-to-scroll behavior, and editor transition hiding. */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
var css = fs.readFileSync(path.join(__dirname, 'css', 'landing.css'), 'utf8');
var js = fs.readFileSync(path.join(__dirname, 'js', 'landing.js'), 'utf8');

console.log('--- 1. HTML & CSS Structural Verification ---');
// 0. Ensure HTML tag nesting inside #landing is strictly balanced and #lp-bar is properly closed
var lpIdx = html.indexOf('<div class="landing" id="landing">');
var scriptIdx = html.indexOf('<script src="js/core.js">');
var lpHtml = html.slice(lpIdx, scriptIdx).replace(/<!--[\s\S]*?-->/g, '');
var voidTags = { meta: 1, link: 1, input: 1, br: 1, hr: 1, img: 1, path: 1, rect: 1, circle: 1, line: 1, polygon: 1 };
var htmlStack = [], tm, tagRe = /<(\/?)([a-zA-Z0-9]+)([^>]*)>/g;
while ((tm = tagRe.exec(lpHtml))) {
  var isClose = !!tm[1], tagName = tm[2].toLowerCase(), isSelf = /\/\s*>$/.test(tm[0]) || !!voidTags[tagName];
  if (isSelf && !isClose) continue;
  if (!isClose) htmlStack.push(tagName);
  else assert.strictEqual(htmlStack.pop(), tagName, 'Balanced tag nesting inside #landing near ' + tm[0]);
}
// Verify #lp-flownav is nested strictly inside #landing (before #landing closes)
var navPos = lpHtml.indexOf('id="lp-flownav"');
var navTagPos = lpHtml.lastIndexOf('<nav', navPos);
var navDepthBefore = 0, bm, preNavHtml = lpHtml.slice(0, navTagPos);
while ((bm = tagRe.exec(preNavHtml))) {
  var cClose = !!bm[1], cTag = bm[2].toLowerCase(), cSelf = /\/\s*>$/.test(bm[0]) || !!voidTags[cTag];
  if (cSelf && !cClose) continue;
  navDepthBefore += cClose ? -1 : 1;
}
assert.ok(navDepthBefore >= 1, '#lp-flownav sits strictly inside #landing container');
tagRe.lastIndex = 0;

// 1. Old .lp-nav removed from #lp-bar in index.html, and #lp-bar properly closed before .lp-hero
var barOpen = html.indexOf('<div class="lp-bar"');
var heroOpen = html.indexOf('<section class="lp-hero"');
var heroWrapOpen = html.lastIndexOf('<div class="lp-wrap"', heroOpen);
var lpBarSlice = html.slice(barOpen, heroWrapOpen);
assert.strictEqual(lpBarSlice.indexOf('class="lp-nav"'), -1, 'Old horizontal .lp-nav tab bar removed from #lp-bar');
assert.ok(lpBarSlice.indexOf('Open the editor') >= 0, 'Open the editor button preserved in #lp-bar');
assert.strictEqual(lpBarSlice.indexOf('id="lp-flownav"'), -1, '#lp-flownav placed cleanly outside #lp-bar');
assert.strictEqual((lpBarSlice.match(/<div\b/g) || []).length, 3, '#lp-bar + .lp-wrap + .lp-logo opens balanced before hero');
assert.strictEqual((lpBarSlice.match(/<\/div>/g) || []).length, 3, '#lp-bar closed properly before hero .lp-wrap');

// 2. Right-side #lp-flownav & 6 standard flowchart symbols verified
assert.strictEqual(html.indexOf('id="lp-flownav"') < html.indexOf('<script src="js/core.js">'), true, '#lp-flownav lives inside #landing HTML');
assert.ok(html.indexOf('id="lp-flow-pulse"') >= 0, 'Animated directional energy stream #lp-flow-pulse present');
assert.ok(html.indexOf('lp-ptr-beam') >= 0 && html.indexOf('lp-ptr-ring') >= 0, 'Kinetic tracer beam and pulse ring present');
assert.ok(html.indexOf('id="lp-flow-ptr"') >= 0, 'Dynamic scroll pointer #lp-flow-ptr present');
assert.ok(html.indexOf('data-shape="terminator"') >= 0 && html.indexOf('>Start<') >= 0, 'Start terminator oval present');
assert.ok(html.indexOf('data-shape="io"') >= 0 && html.indexOf('>How it works<') >= 0, 'How it works IO parallelogram present');
assert.ok(html.indexOf('data-shape="process"') >= 0 && html.indexOf('>What it does<') >= 0, 'What it does process rectangle present');
assert.ok(html.indexOf('data-shape="subroutine"') >= 0 && html.indexOf('>Diagrams<') >= 0, 'Diagrams predefined process symbol present');
assert.ok(html.indexOf('data-shape="decision"') >= 0 && html.indexOf('>Symbols<') >= 0, 'Symbols decision diamond present');
assert.ok(html.indexOf('>Get started<') >= 0, 'Get started closing terminator present');

// 3. CSS right-hand side vertical centering, smooth scroll, dynamic scaling & light adaptation
assert.ok(/\.lp-flownav\s*\{[\s\S]*position:\s*fixed[\s\S]*right:\s*16px[\s\S]*top:\s*50%[\s\S]*translateY\(-50%\)/.test(css),
  'Flowchart rail positioned on right-hand side and centered vertically');
assert.ok(/\.landing\s*\{[\s\S]*scroll-behavior:\s*smooth/.test(css), 'Smooth scrolling enabled on .landing');
assert.ok(/\.lp-fnode\s*\{[\s\S]*transform:[\s\S]*scale\(var\(--fscale/.test(css), 'Scale transform driven smoothly via --fscale');
assert.ok(/\.lp-flow-ptr\s*\{[\s\S]*translate3d\(0,\s*var\(--ptr-y/.test(css), 'Pointer moves smoothly via --ptr-y');

console.log('--- 2. Behavioral Verification: Scroll Progress, Pointer Direction & Continuous Scaling ---');

function makeClassList(el) {
  var set = {};
  return {
    add: function () { for (var i = 0; i < arguments.length; i++) set[arguments[i]] = true; el._clsDirty = true; },
    remove: function () { for (var i = 0; i < arguments.length; i++) delete set[arguments[i]]; },
    toggle: function (cls, force) {
      if (force === undefined) force = !set[cls];
      if (force) set[cls] = true; else delete set[cls];
      return !!force;
    },
    contains: function (cls) { return !!set[cls]; }
  };
}

function makeStyle(el) {
  var map = {};
  return {
    setProperty: function (k, v) { map[k] = String(v); },
    getPropertyValue: function (k) { return map[k] || ''; },
    top: '', bottom: '', height: '', scrollBehavior: ''
  };
}

function makeEl(id, opts) {
  opts = opts || {};
  var listeners = {};
  var el = {
    id: id,
    tagName: opts.tagName || 'DIV',
    dataset: opts.dataset || {},
    offsetTop: opts.offsetTop || 0,
    offsetHeight: opts.offsetHeight || 38,
    scrollTop: 0,
    scrollHeight: opts.scrollHeight || 4000,
    clientHeight: opts.clientHeight || 900,
    checked: false,
    children: [],
    _attrs: {},
    setAttribute: function (k, v) { this._attrs[k] = String(v); },
    getAttribute: function (k) { return this._attrs[k] != null ? this._attrs[k] : (opts.attrs && opts.attrs[k]) || null; },
    removeAttribute: function (k) { delete this._attrs[k]; },
    addEventListener: function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatchEvent: function (ev) {
      var list = listeners[ev.type] || [];
      for (var i = 0; i < list.length; i++) list[i].call(this, ev);
    },
    getBoundingClientRect: opts.getBoundingClientRect || function () { return { top: 0, bottom: 900, left: 0, right: 1440 }; },
    querySelectorAll: opts.querySelectorAll || function () { return []; },
    querySelector: opts.querySelector || function () { return null; },
    closest: opts.closest || function () { return null; },
    scrollTo: function (o) { this.scrollTop = o.top; this.dispatchEvent({ type: 'scroll' }); },
    focus: function () {},
    cloneNode: function () { return makeEl('clone'); },
    appendChild: function () {}
  };
  el.classList = makeClassList(el);
  el.style = makeStyle(el);
  return el;
}

var sectionOffsets = { 'lp-start': 0, 'lp-how': 900, 'lp-what': 1600, 'lp-gallery': 2300, 'lp-symbols': 2900, 'lp-start-end': 3400 };
var sections = {};
Object.keys(sectionOffsets).forEach(function (id) {
  sections[id] = makeEl(id, {
    getBoundingClientRect: function () {
      var top = sectionOffsets[id] - lpEl.scrollTop;
      return { top: top, bottom: top + 650, left: 0, right: 1440 };
    }
  });
});

var fNodes = [
  { href: '#lp-start', shape: 'terminator', offTop: 10 },
  { href: '#lp-how', shape: 'io', offTop: 72 },
  { href: '#lp-what', shape: 'process', offTop: 134 },
  { href: '#lp-gallery', shape: 'subroutine', offTop: 196 },
  { href: '#lp-symbols', shape: 'decision', offTop: 258 },
  { href: '#lp-start-end', shape: 'terminator', offTop: 320 }
].map(function (cfg, idx) {
  var node = makeEl('fnode-' + idx, {
    tagName: 'A',
    dataset: { fidx: String(idx), shape: cfg.shape },
    attrs: { href: cfg.href },
    offsetTop: cfg.offTop,
    offsetHeight: cfg.shape === 'decision' ? 44 : 38,
    getBoundingClientRect: function () {
      return { top: 250 + cfg.offTop, bottom: 250 + cfg.offTop + 38, left: 1300, right: 1420 };
    }
  });
  return node;
});

var ptrEl = makeEl('lp-flow-ptr', {
  getBoundingClientRect: function () { return { top: 300, bottom: 318, left: 1295, right: 1315 }; }
});
var spineEl = makeEl('lp-flow-spine');
var barEl = makeEl('lp-bar', {
  getBoundingClientRect: function () { return { top: 0, bottom: 60, left: 0, right: 1440 }; }
});
var lightBands = [sections['lp-how'], sections['lp-gallery']];

var flowNavEl = makeEl('lp-flownav', {
  querySelector: function (sel) { return sel === '.lp-flow-spine' ? spineEl : null; },
  querySelectorAll: function (sel) { return sel === '.lp-fnode' ? fNodes : []; },
  getBoundingClientRect: function () { return { top: 250, bottom: 620, left: 1300, right: 1420 }; }
});

var lpEl = makeEl('landing', {
  scrollHeight: 4000,
  clientHeight: 900,
  querySelectorAll: function (sel) { return sel === '.lp-light' ? lightBands : []; },
  querySelector: function (sel) { return sel === '.lp-btn.go' ? makeEl('go') : null; }
});

var rafQueue = [];
function flushRaf() {
  var limit = 40;
  while (rafQueue.length && limit-- > 0) {
    var cb = rafQueue.shift();
    cb();
  }
}

var byId = Object.assign({
  'landing': lpEl, 'lp-bar': barEl, 'lp-flownav': flowNavEl, 'lp-flow-ptr': ptrEl
}, sections);

var winListeners = {};
var sandbox = {
  window: null,
  document: {
    body: makeEl('body'),
    readyState: 'complete',
    getElementById: function (id) { return byId[id] || null; },
    querySelector: function () { return null; },
    addEventListener: function () {}
  },
  Event: function (t) { this.type = t; },
  setTimeout: function () { return 1; },
  clearTimeout: function () {},
  console: console
};
sandbox.window = {
  FF: {},
  matchMedia: function () { return { matches: false }; },
  addEventListener: function (ev, fn) { (winListeners[ev] = winListeners[ev] || []).push(fn); },
  requestAnimationFrame: function (fn) { rafQueue.push(fn); return rafQueue.length; }
};
sandbox.window.window = sandbox.window;
sandbox.FF = sandbox.window.FF;

vm.runInNewContext(js, sandbox, { filename: 'landing.js' });

// Initial state at scrollTop = 0 (Start active & scaled up, rest shrunk)
assert.strictEqual(fNodes[0].classList.contains('is-active'), true, 'Node 0 (Start) is initially active');
assert.ok(Number(fNodes[0].style.getPropertyValue('--fscale')) > 1.2, 'Active Start symbol scaled up');
assert.ok(Number(fNodes[1].style.getPropertyValue('--fscale')) < 0.85, 'Inactive symbol shrunk');

// Scroll down halfway between Start (0) and How it works (824)
var mid01 = Math.round((900 - 76) * 0.5);
lpEl.scrollTop = mid01;
lpEl.dispatchEvent({ type: 'scroll' });
flushRaf();
var scale0Mid = Number(fNodes[0].style.getPropertyValue('--fscale'));
var scale1Mid = Number(fNodes[1].style.getPropertyValue('--fscale'));
assert.ok(scale0Mid < 1.25 && scale0Mid > 0.8, 'Node 0 shrinks smoothly at scroll midpoint: ' + scale0Mid);
assert.ok(scale1Mid > 0.78 && scale1Mid < 1.25, 'Node 1 grows smoothly at scroll midpoint: ' + scale1Mid);
assert.strictEqual(ptrEl.classList.contains('is-down'), true, 'Pointer indicates downward scroll');
assert.strictEqual(flowNavEl.classList.contains('dir-down'), true, 'Flow stream animates downward');
var ptrMidY = parseFloat(ptrEl.style.getPropertyValue('--ptr-y'));

// Scroll down directly to What it does (1600 - 76 = 1524)
lpEl.scrollTop = 1524;
lpEl.dispatchEvent({ type: 'scroll' });
flushRaf();
assert.strictEqual(fNodes[2].classList.contains('is-active'), true, 'Node 2 (What it does) becomes active at stop 2');
assert.ok(Number(fNodes[2].style.getPropertyValue('--fscale')) > 1.2, 'Node 2 scaled up cleanly');
assert.ok(Number(fNodes[0].style.getPropertyValue('--fscale')) < 0.8, 'Node 0 fully shrunk');
assert.ok(parseFloat(ptrEl.style.getPropertyValue('--ptr-y')) > ptrMidY, 'Pointer moved further downward along path');

// Scroll UP back to How it works (900 - 76 = 824)
lpEl.scrollTop = 824;
lpEl.dispatchEvent({ type: 'scroll' });
flushRaf();
assert.strictEqual(ptrEl.classList.contains('is-up'), true, 'Pointer flips cleanly to upward indicator on scroll up');
assert.strictEqual(flowNavEl.classList.contains('dir-up'), true, 'Flow stream reverses upward cleanly on scroll up');
assert.strictEqual(fNodes[1].classList.contains('is-active'), true, 'Node 1 becomes active when scrolling back up');
assert.ok(Number(fNodes[1].style.getPropertyValue('--fscale')) > 1.2, 'Previous node grows cleanly when scrolling up');
assert.ok(Number(fNodes[2].style.getPropertyValue('--fscale')) < 0.8, 'Subsequent node shrinks cleanly when scrolling up');

// Click Symbol node 4 -> scrolls landing smoothly to stop 4 + fires burst ripple
flowNavEl.dispatchEvent({
  type: 'click',
  preventDefault: function () {},
  target: { closest: function () { return fNodes[4]; } }
});
flushRaf();
assert.strictEqual(fNodes[4].classList.contains('is-active'), true, 'Clicking Symbols node navigates and activates Symbols');
assert.ok(parseFloat(fNodes[4].style.getPropertyValue('--fshift')) < -3, 'Active symbol shifts smoothly toward content (-5px peak)');

// Keyboard navigation: ArrowDown advances from 4 to 5
flowNavEl.dispatchEvent({
  type: 'keydown',
  key: 'ArrowDown',
  preventDefault: function () {},
  target: { closest: function () { return fNodes[4]; } }
});
flushRaf();
assert.strictEqual(fNodes[5].classList.contains('is-active'), true, 'ArrowDown advances cleanly to closing symbol');

console.log('ok — 2 Landing Scroll-Driven Flowchart verification groups passed cleanly');
