'use strict';
/**
 * Shared lightweight DOM utilities, accessible language switcher dropdown,
 * and offline Service Worker registration across all 14 static pages.
 */
globalThis.$ = function (selector, root) {
  return (root || document).querySelector(selector);
};
globalThis.$$ = function (selector, root) {
  return Array.prototype.slice.call((root || document).querySelectorAll(selector));
};

document.addEventListener('click', function (event) {
  var langMenu = document.getElementById('langMenu');
  var langBtn = document.getElementById('langToggle');
  if (!langMenu || !langBtn) return;
  var shouldOpen = Boolean(event.target.closest('#langToggle')) && langMenu.hidden;
  langMenu.hidden = !shouldOpen;
  langBtn.setAttribute('aria-expanded', String(shouldOpen));
});

document.addEventListener('keydown', function (event) {
  if (event.key === 'Escape') {
    var langMenu = document.getElementById('langMenu');
    var langBtn = document.getElementById('langToggle');
    if (langMenu && langBtn) {
      langMenu.hidden = true;
      langBtn.setAttribute('aria-expanded', 'false');
    }
  }
});

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  var swUrl = document.documentElement.dataset.swPath || './sw.js';
  navigator.serviceWorker.register(swUrl).catch(function () {});
}
