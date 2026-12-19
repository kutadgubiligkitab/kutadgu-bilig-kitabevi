/*
  kt-theme.js — day / night switch for the redesigned public pages.
  The colour tokens live in kt-home.css (:root for day, html[data-theme="night"]
  for night). The initial data-theme is set by a tiny inline script in <head>
  so the page never paints in the wrong mode. This file only wires the header
  toggle(s), saves the choice and keeps the theme-color meta in step.
*/
(function () {
  'use strict';

  var KEY = 'kutadgu-theme';
  var COLOR = { day: '#F6F2E9', night: '#1B1714' };
  var LABEL = { day: 'كېچىلىك ھالەت', night: 'كۈندۈزلۈك ھالەت' };
  var root = document.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
  var hasChoice = false;
  var animTimer = null;

  function stored() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'day' || v === 'night' ? v : null;
    } catch (e) { return null; }
  }

  function meta() {
    var m = document.querySelector('meta[name="theme-color"]');
    if (!m) {
      m = document.createElement('meta');
      m.name = 'theme-color';
      document.head.appendChild(m);
    }
    return m;
  }

  function paint(mode) {
    root.setAttribute('data-theme', mode);
    meta().content = COLOR[mode];
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      // The label names the action: switch to the other mode.
      var next = mode === 'night' ? 'day' : 'night';
      buttons[i].setAttribute('aria-label', LABEL[next]);
      buttons[i].setAttribute('title', LABEL[next]);
      buttons[i].setAttribute('aria-pressed', mode === 'night' ? 'true' : 'false');
    }
  }

  function current() {
    return root.getAttribute('data-theme') === 'night' ? 'night' : 'day';
  }

  function animate() {
    if (reduce && reduce.matches) return;
    root.classList.add('kt-theme-anim');
    clearTimeout(animTimer);
    animTimer = setTimeout(function () {
      root.classList.remove('kt-theme-anim');
    }, 230);
  }

  function setMode(mode, save) {
    if (mode !== 'day' && mode !== 'night') return;
    animate();
    paint(mode);
    if (save) {
      hasChoice = true;
      try { localStorage.setItem(KEY, mode); } catch (e) { /* private mode */ }
    }
  }

  function bind() {
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function () {
        setMode(current() === 'night' ? 'day' : 'night', true);
      });
    }
    paint(current());
  }

  // Another tab changed the choice: follow it.
  window.addEventListener('storage', function (e) {
    if (e.key !== KEY) return;
    var v = stored();
    if (v) setMode(v, false);
  });

  // Without a saved choice, follow the system setting as it changes.
  if (dark && dark.addEventListener) {
    dark.addEventListener('change', function (e) {
      if (!hasChoice && !stored()) setMode(e.matches ? 'night' : 'day', false);
    });
  }

  hasChoice = !!stored();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
