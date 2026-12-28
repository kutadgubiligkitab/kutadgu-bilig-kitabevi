/**
 * New admin only: "pick from existing values" lists for the book editor and the sets editor.
 * It replaces attachCombobox / uniqueValuesFromRows of the shared helper on this page only
 * (the previous admin keeps the original behaviour). It never changes what is saved:
 * it only fills the text field with a value the admin taps.
 *
 * - matching ignores spelling variants (ي/ى, ە/ې/ه, ك/ڭ, و/ۇ/ۆ/ۈ, hamza, extra spaces, zero-width marks)
 * - matches anywhere in the word
 * - most used values first, with the number of books next to each value
 * - a list may carry other spellings of a value (items.also): they find it, and the value itself is shown and filled in
 * - with {manual: true} nothing is highlighted until an arrow key is pressed, so Enter never swaps a newly typed
 *   value for an existing one; the list also closes when the field is left
 */
(function (root) {
  'use strict';
  var S = root.KutadguBookEntrySuggest;
  if (!S || S.__knEnhanced) return;

  var MAX = 8;
  var seq = 0;

  function text(v) { return String(v == null ? '' : v).replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff\u00ad]/g, '').replace(/\s+/g, ' ').trim(); }

  // The comparison form of a value: same for spelling variants of the same word.
  function key(v) {
    var s = String(v == null ? '' : v);
    try { s = s.normalize('NFKC'); } catch (e) {}
    s = s.toLowerCase()
      .replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff\u00ad\u0640]/g, '')
      .replace(/[\u064b-\u065f\u0670]/g, '')
      .replace(/[\u064a\u0649\u06cc\u06d2]/g, '\u0649')
      .replace(/[\u06d0\u06d5\u0647\u06be\u06c1]/g, '\u06d5')
      .replace(/[\u0643\u06a9\u06ad]/g, '\u0643')
      .replace(/[\u06c7\u06c6\u06c8\u0648]/g, '\u0648')
      .replace(/\u0626/g, '')
      .replace(/[\s.\-_\u00b7\u2022,،;:'"«»()]/g, '');
    return s;
  }

  // Distinct values (exactly as typed, spaces tidied), most used first.
  S.uniqueValuesFromRows = function (rows, field) {
    var counts = Object.create(null);
    var order = [];
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
      var t = text(row && row[field]);
      if (!t) return;
      if (counts[t] == null) { counts[t] = 0; order.push(t); }
      counts[t] += 1;
    });
    order.sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); });
    order.counts = counts;
    return order;
  };

  function filter(items, query) {
    var needle = key(query);
    if (!needle) return [];
    var counts = items && items.counts || {};
    var also = items && items.also || {};
    var list = (Array.isArray(items) ? items : []).map(function (t, i) {
      var found = [t].concat(also[t] || []).map(function (v) { return key(v).indexOf(needle); }).filter(function (n) { return n >= 0; });
      var at = found.length ? Math.min.apply(Math, found) : -1;
      return at < 0 ? null : { t: t, at: at, i: i, n: counts[t] || 0 };
    }).filter(Boolean);
    list.sort(function (a, b) { return b.n - a.n || (a.at === 0 ? 0 : 1) - (b.at === 0 ? 0 : 1) || a.i - b.i; });
    return list.slice(0, MAX);
  }
  S.filterContains = function (items, query, limit) {
    return filter(items, query).slice(0, limit == null ? MAX : limit).map(function (x) { return x.t; });
  };

  function wrapFor(input) {
    var p = input.parentElement;
    if (p && p.classList.contains('kutadgu-combo')) return p;
    var w = document.createElement('div');
    w.className = 'kutadgu-combo';
    input.parentNode.insertBefore(w, input);
    w.appendChild(input);
    return w;
  }

  S.attachCombobox = function (input, getItems, options) {
    var manual = !!(options && options.manual);
    if (!input || !input.parentNode || input.dataset.kutadguComboBound === '1') return null;
    input.dataset.kutadguComboBound = '1';
    seq += 1;
    var id = 'kn-sg-' + seq;
    var wrap = wrapFor(input);
    var ul = document.createElement('ul');
    ul.id = id; ul.className = 'kutadgu-combo-list kn-sg-list'; ul.setAttribute('role', 'listbox'); ul.setAttribute('dir', 'rtl'); ul.hidden = true;
    wrap.appendChild(ul);
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-controls', id);
    input.setAttribute('autocomplete', 'off'); input.setAttribute('spellcheck', 'false');
    var active = -1, shown = [];

    function close() {
      ul.hidden = true; ul.innerHTML = ''; active = -1; wrap.classList.remove('kn-sg-up');
      input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
    }
    function setActive(i) {
      var o = ul.querySelectorAll('[role="option"]');
      if (!o.length) { active = -1; return; }
      if (i < 0) i = o.length - 1;
      if (i >= o.length) i = 0;
      active = i;
      for (var k = 0; k < o.length; k++) { o[k].classList.toggle('is-active', k === i); o[k].setAttribute('aria-selected', k === i ? 'true' : 'false'); }
      input.setAttribute('aria-activedescendant', o[i].id);
      if (o[i].scrollIntoView) o[i].scrollIntoView({ block: 'nearest' });
    }
    function apply(v) {
      input.value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      close();
    }
    // Keep the list inside the visible part of the screen (phone keyboards cover the bottom).
    function place() {
      if (ul.hidden) return;
      var vv = root.visualViewport;
      var viewH = vv ? vv.height : root.innerHeight;
      var r = input.getBoundingClientRect();
      var below = viewH - r.bottom - 12;
      var above = r.top - 12;
      var up = below < 150 && above > below;
      wrap.classList.toggle('kn-sg-up', up);
      ul.style.maxHeight = Math.max(96, Math.min(260, up ? above : below)) + 'px';
    }
    function render() {
      var items = typeof getItems === 'function' ? getItems() : [];
      shown = filter(items, input.value);
      ul.innerHTML = '';
      if (!shown.length || !text(input.value)) { close(); return; }
      shown.forEach(function (x, i) {
        var li = document.createElement('li');
        li.id = id + '-o' + i; li.className = 'kutadgu-combo-option kn-sg-option';
        li.setAttribute('role', 'option'); li.setAttribute('aria-selected', 'false');
        var label = document.createElement('span'); label.className = 'kn-sg-text'; label.textContent = x.t;
        li.appendChild(label);
        if (x.n > 0) { var n = document.createElement('span'); n.className = 'kn-sg-count'; n.textContent = String(x.n); li.appendChild(n); }
        li.addEventListener('mousedown', function (e) { e.preventDefault(); apply(x.t); });
        ul.appendChild(li);
      });
      ul.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      place();
      if (manual) { active = -1; input.removeAttribute('aria-activedescendant'); } else setActive(0);
    }
    input.addEventListener('input', render);
    input.addEventListener('focus', function () {
      render();
      // On a phone, bring the field up so the keyboard does not cover the list.
      if (root.matchMedia && root.matchMedia('(max-width: 700px)').matches && input.scrollIntoView) {
        setTimeout(function () { try { input.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {} place(); }, 250);
      }
    });
    input.addEventListener('keydown', function (e) {
      if (ul.hidden) { if (e.key === 'ArrowDown' && text(input.value)) { e.preventDefault(); render(); } return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
      else if (e.key === 'Enter') {
        if (active >= 0 && shown[active]) { e.preventDefault(); apply(shown[active].t); }
        else if (manual) { e.preventDefault(); close(); }
      }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    document.addEventListener('mousedown', function (e) { if (!wrap.contains(e.target)) close(); });
    if (manual) {
      input.addEventListener('blur', close);
      // dragging the list's scroll bar must not count as leaving the field
      ul.addEventListener('mousedown', function (e) { e.preventDefault(); });
    }
    if (root.visualViewport) root.visualViewport.addEventListener('resize', place);
    return { close: close, render: render, getVisible: function () { return shown.map(function (x) { return x.t; }); } };
  };

  S.matchKey = key;
  S.__knEnhanced = true;
})(typeof globalThis !== 'undefined' ? globalThis : window);
