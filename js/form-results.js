(function () {
  const tooltip = document.createElement('div');
  tooltip.className = 'form-tooltip';
  tooltip.hidden = true;
  // Each badge already exposes the full result as its accessible name.
  tooltip.setAttribute('aria-hidden', 'true');
  document.body.append(tooltip);

  window.Slaps.formBadge = function ({ outcome, opponent, rounds_for, rounds_against }, className, date = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.dataset.formBadge = '';
    button.textContent = outcome;
    const result = outcome === 'W' ? 'Win' : 'Loss';
    const label = [opponent ? result + ' vs ' + opponent : result];
    if (Number.isFinite(rounds_for) && Number.isFinite(rounds_against)) {
      label.push(rounds_for + '–' + rounds_against + ' rounds');
    }
    if (date) label.push(date);
    button.setAttribute('aria-label', label.join(' · '));
    return button;
  };

  let dismissTimer;
  let activeBadge;
  function hide() {
    clearTimeout(dismissTimer);
    tooltip.hidden = true;
    activeBadge = null;
  }

  function show(badge) {
    clearTimeout(dismissTimer);
    activeBadge = badge;
    tooltip.textContent = badge.getAttribute('aria-label');
    tooltip.hidden = false;
    const rect = badge.getBoundingClientRect();
    const gap = 4;
    const left = rect.left + (rect.width - tooltip.offsetWidth) / 2;
    tooltip.style.left = Math.max(gap, Math.min(left, document.documentElement.clientWidth - tooltip.offsetWidth - gap)) + 'px';
    const above = rect.top - tooltip.offsetHeight - gap;
    tooltip.style.top = (above >= gap ? above : rect.bottom + gap) + 'px';
  }

  document.addEventListener('pointerover', event => {
    const badge = event.target.closest('[data-form-badge]');
    if (badge) show(badge);
    if (event.target === tooltip) clearTimeout(dismissTimer);
  });
  document.addEventListener('pointerout', event => {
    if (event.pointerType !== 'touch' && (event.target.closest('[data-form-badge]') || event.target === tooltip)) {
      dismissTimer = setTimeout(hide, 140);
    }
  });
  for (const eventName of ['focusin', 'click']) {
    document.addEventListener(eventName, event => {
      const badge = event.target.closest('[data-form-badge]');
      if (badge) show(badge);
      else if (event.target !== tooltip) hide();
    });
  }
  document.addEventListener('focusout', event => {
    if (event.target.closest('[data-form-badge]')) hide();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') hide();
  });
  document.addEventListener('scroll', () => {
    if (!activeBadge) return;
    if (activeBadge === document.activeElement && activeBadge.matches(':focus-visible')) {
      const rect = activeBadge.getBoundingClientRect();
      if (rect.top >= 0 && rect.bottom <= window.innerHeight &&
          rect.left >= 0 && rect.right <= document.documentElement.clientWidth) {
        show(activeBadge);
        return;
      }
    }
    hide();
  }, true);
  window.addEventListener('resize', hide);
})();
