'use strict';
// Pauses the liquid glass background animation while the window is hidden (tray or
// minimized), so it costs nothing in the background.
(() => {
  const sync = () => document.documentElement.classList.toggle('lg-hidden', document.hidden);
  document.addEventListener('visibilitychange', sync);
  sync();
})();
