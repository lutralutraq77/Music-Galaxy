/* The dark mode button */
(function () {
  'use strict';
  const button = document.querySelector('#theme'), show = () => button.setAttribute('aria-pressed', THEME.dark);
  button.addEventListener('click', () => THEME.flip());
  addEventListener('theme', show);
  show();
})();
