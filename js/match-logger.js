window.createSlapsMatchLogger = function (form, saved = {}, { change, status, setup, playerLabel }) {
  const state = { step: 'landing', mode: '', startedAt: null, finishedAt: null, ...saved };
  const sections = Array.from(form.querySelectorAll('[data-logger-step]'));
  const controls = form.elements;
  const find = selector => form.querySelector(selector);
  const start = find('#start-match');
  const finish = find('#finish-match');
  const counters = Array.from(form.querySelectorAll('[data-counter]'));
  const scores = Array.from(form.querySelectorAll('[data-score]'));
  const clocks = Array.from(form.querySelectorAll('[data-match-clock]'));
  const liveFields = [...new Set(scores.map(output => controls[output.dataset.score]))];
  let locked = false;

  function elapsed() {
    return state.startedAt === null ? 0 : Math.max(0, Math.floor(((state.finishedAt ?? Date.now()) - state.startedAt) / 1000));
  }

  function tick() {
    const total = elapsed();
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor(total / 60) % 60;
    const parts = hours ? [hours, minutes, total % 60] : [minutes, total % 60];
    const text = parts.map(value => String(value).padStart(2, '0')).join(':');
    for (const clock of clocks) if (clock.textContent !== text) clock.textContent = text;
  }

  function update() {
    const started = state.startedAt !== null;
    const live = state.mode === 'live';
    for (const button of counters) {
      const value = Number(controls[button.dataset.counter].value);
      const side = Number(button.dataset.counter[6]);
      const metric = button.dataset.counter.endsWith('_games') ? 'round' : 'slap';
      const decrement = Number(button.dataset.delta) < 0;
      button.disabled = locked || !started || (decrement ? value <= 0 : value >= 10000);
      button.setAttribute('aria-label', `${decrement ? 'Subtract' : 'Add'} one ${metric} for ${playerLabel(side)}`);
    }
    for (const output of scores) output.textContent = controls[output.dataset.score].value || '0';
    start.hidden = started;
    finish.hidden = !started;
    find('[data-setup-back]').hidden = started;
    find('#past-scores').hidden = live;
    find('#live-scores').hidden = !live;
    find('#review-duration').hidden = !live;
    find('#review-setup').hidden = !live;
    tick();
  }

  function show(step, focus = true) {
    state.step = step;
    for (const section of sections) section.hidden = section.dataset.loggerStep !== step;
    find('#logger-submit-actions').hidden = step !== 'review';
    update();
    if (focus) {
      status('');
      find(`[data-logger-step="${step}"] h1`)?.focus();
    }
    change();
  }

  for (const button of form.querySelectorAll('[data-next]')) {
    button.addEventListener('click', () => show(button.dataset.next === 'when' && state.startedAt !== null ? 'review' : button.dataset.next));
  }
  for (const button of form.querySelectorAll('[data-mode]')) {
    button.addEventListener('click', () => {
      state.mode = button.dataset.mode;
      show('setup');
    });
  }
  find('#logger-continue').addEventListener('click', () => {
    if (setup()) show(state.mode === 'live' ? 'score' : 'review');
  });
  start.addEventListener('click', () => {
    if (state.startedAt !== null) return;
    for (const field of liveFields) field.value = '0';
    state.startedAt = Date.now();
    update();
    change();
    counters[1].focus();
  });
  for (const button of counters) button.addEventListener('click', () => {
    const field = controls[button.dataset.counter];
    field.value = String(Math.max(0, Math.min(10000, Number(field.value) + Number(button.dataset.delta))));
    update();
    change();
  });
  finish.addEventListener('click', () => {
    if (state.startedAt === null) return;
    state.finishedAt ??= Date.now();
    show('review');
  });
  find('#review-back').addEventListener('click', () => show(state.mode === 'live' ? 'score' : 'setup'));
  form.addEventListener('input', update);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('pageshow', tick);
  window.setInterval(() => { if (state.step === 'score' && state.finishedAt === null) tick(); }, 250);

  // The shared form takes the first snapshot after this controller is assigned.
  for (const section of sections) section.hidden = section.dataset.loggerStep !== state.step;
  find('#logger-submit-actions').hidden = state.step !== 'review';
  update();
  return { state, elapsed, update,
    lock(value) {
      locked = value;
      if (value && state.step !== 'review' && state.step !== 'receipt') show('review', false);
      update();
    },
    validateReview() {
      if (state.step !== 'review') return false;
      for (const field of [controls.winner_side, ...liveFields,
        ...form.querySelectorAll('.secondary-fields input')]) {
        if (field.validity.valid) continue;
        const details = field.closest('details');
        if (details) details.open = true;
        if (!field.closest('[hidden]')) field.reportValidity();
        else status('Enter whole numbers from 0 to 10000 for each score.', 'error', true);
        return false;
      }
      return true;
    },
    receipt(result, message) {
      form.hidden = false;
      find('#logger-receipt-status').textContent = message;
      find('#logger-receipt-id').textContent = result.id;
      find('#logger-result-link').href = 'matchtable.html?' + new URLSearchParams({ match: result.id, fresh: '1' });
      if (result.competitionId) {
        const link = find('#logger-competition-link');
        link.href = 'competition.html?' + new URLSearchParams({ comp: result.competitionId });
        link.hidden = false;
      }
      find('#new-draft').disabled = false;
      show('receipt');
    }
  };
};
