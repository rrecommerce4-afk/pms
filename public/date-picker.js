// The app's own calendar popup for every <input type="date">. The real input stays, so typing a
// date and required/min/max keep working. Phones keep their own picker.
// A form (or part of one) marked data-range holds a From and a To field: one click picks the first day, the next
// click the last day, then the form is sent. Closing after the first click means that one day.
// In a day bar (.day-pick) a typed date is sent on Enter or on leaving the form, not at every keystroke.
(function () {
  if (!HTMLElement.prototype.showPopover || window.matchMedia('(pointer: coarse)').matches) {
    document.addEventListener('change', function (e) { if (e.target.matches('.day-pick input[type="date"]')) e.target.form.submit(); });
    return;
  }

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var input = null; // the field being filled in
  var cursor = null; // the day the keyboard is on; its month is the one shown
  var range = null; // [from field, to field] when the field is part of a From-To pair
  var anchor = ''; // the first day of a pair, while the last one is still to be picked
  var unsent = null; // a pair with only its first day picked so far
  var sendTimer;
  var pop = document.createElement('div');
  pop.className = 'dp';
  pop.setAttribute('popover', 'auto');
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Choose a date');
  document.body.appendChild(pop);

  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function parse(s) { var p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function plusDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  // Same day in another month, or that month's last day when it is shorter.
  function plusMonths(d, n) {
    var last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
    return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last));
  }
  function allowed(s) { return (!input.min || s >= input.min) && (!input.max || s <= input.max); }

  // The chosen days: one, or both ends of a pair.
  function isChosen(s) { return range ? s === range[0].value || s === range[1].value : s === input.value; }
  function isBetween(s, a, b) { return !!a && !!b && (a < b ? s > a && s < b : s > b && s < a); }

  function render() {
    var today = iso(new Date());
    var first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    var nav = function (months, label, sign) { return '<button type="button" class="dp-nav" data-move="' + months + '" aria-label="' + label + '">' + sign + '</button>'; };
    var html = range ? '<div class="dp-hint" aria-live="polite">' + (anchor ? 'Now pick the <b>To</b> date' : 'Pick the <b>From</b> date') + '</div>' : '';
    html += '<div class="dp-head">' + nav(-12, 'Previous year', '«') + nav(-1, 'Previous month', '‹') +
      '<div class="dp-title" aria-live="polite">' + MONTHS[cursor.getMonth()] + ' <b>' + cursor.getFullYear() + '</b></div>' +
      nav(1, 'Next month', '›') + nav(12, 'Next year', '»') + '</div><div class="dp-grid">';
    DAYS.forEach(function (d) { html += '<span class="dp-wd" aria-hidden="true">' + d.slice(0, 2) + '</span>'; });
    for (var i = 0; i < 42; i++) {
      var d = plusDays(first, i - first.getDay()), s = iso(d);
      var cls = 'dp-day' + (d.getMonth() !== cursor.getMonth() ? ' out' : '') + (d.getDay() === 0 ? ' sun' : '') + (s === today ? ' today' : '') + (isChosen(s) ? ' sel' : '') + (range && isBetween(s, range[0].value, range[1].value) ? ' mid' : '');
      html += '<button type="button" class="' + cls + '" data-day="' + s + '" tabindex="' + (s === iso(cursor) ? 0 : -1) + '" aria-pressed="' + isChosen(s) + '" aria-label="' +
        DAYS[d.getDay()] + ', ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() + '"' + (allowed(s) ? '' : ' disabled') + '>' + d.getDate() + '</button>';
    }
    html += '</div><div class="dp-foot">';
    [['Yesterday', -1], ['Today', 0], ['Tomorrow', 1]].forEach(function (q) {
      var s = iso(plusDays(new Date(), q[1]));
      html += '<button type="button" class="dp-quick' + (s === input.value && (!range || range[0].value === range[1].value) ? ' sel' : '') + '" data-day="' + s + '"' + (allowed(s) ? '' : ' disabled') + '>' + q[0] + '</button>';
    });
    if (!input.required && (range ? range[0].value || range[1].value : input.value)) html += '<button type="button" class="dp-quick clear" data-day="">Clear</button>';
    pop.innerHTML = html + '</div>';
  }
  function focusCursor() {
    var b = pop.querySelector('.dp-day[tabindex="0"]');
    if (b) b.focus({ preventScroll: true });
  }

  function open(el, byKeyboard) {
    clearTimeout(sendTimer);
    input = el;
    var box = el.closest('[data-range]');
    range = box ? box.querySelectorAll('input[type="date"]') : null;
    anchor = range && el === range[1] ? range[0].value : '';
    cursor = el.value || anchor ? parse(el.value || anchor) : new Date();
    render();
    pop.showPopover();
    var r = el.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    var top = r.bottom + 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 8);
    pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
    pop.style.top = top + 'px';
    // After a click the field keeps the keyboard, so the date can still be typed.
    if (byKeyboard) focusCursor();
  }
  function isOpen() { return pop.matches(':popover-open'); }
  function close() { if (isOpen()) pop.hidePopover(); }
  // Fills in both ends of a pair and sends the form.
  function sendRange(pair, a, b) {
    unsent = null;
    pair[0].value = a && b && a > b ? b : a;
    pair[1].value = a && b && a > b ? a : b;
    close();
    pair[0].form.submit();
  }
  function pickInRange(s, isQuick) {
    if (isQuick) return sendRange(range, s, s);
    if (anchor) return sendRange(range, anchor, s);
    anchor = s;
    range[0].value = s;
    range[1].value = '';
    unsent = range;
    cursor = parse(s);
    render();
    focusCursor();
  }
  function pick(s) {
    var el = input;
    close();
    if (el.value === s) return;
    el.value = s;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function dateField(e) {
    var el = e.target;
    return el.matches && el.matches('input[type="date"]') && !el.disabled && !el.readOnly ? el : null;
  }

  // preventDefault stops the browser's own calendar from opening as well.
  document.addEventListener('click', function (e) {
    var el = dateField(e);
    if (el) { e.preventDefault(); open(el, false); }
  });
  document.addEventListener('keydown', function (e) {
    var el = dateField(e);
    if (el && e.key === 'Enter' && el.closest('.day-pick')) { e.preventDefault(); el.form.submit(); }
    else if (el && (e.key === ' ' || e.key === 'F4' || (e.altKey && e.key === 'ArrowDown'))) { e.preventDefault(); open(el, true); }
  });
  document.addEventListener('input', function (e) {
    if (e.target === input && isOpen() && input.value) { cursor = parse(input.value); render(); }
  });

  function sendTyped(el) {
    var form = el.closest('.day-pick');
    if (!form || unsent || isOpen() || form.contains(document.activeElement)) return;
    if (Array.prototype.some.call(form.querySelectorAll('input[type="date"]'), function (el) { return el.value !== el.defaultValue; })) form.submit();
  }
  document.addEventListener('focusout', function (e) { var el = dateField(e); if (el) setTimeout(sendTyped, 0, el); });

  pop.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-day')) {
      var day = b.getAttribute('data-day');
      return range ? pickInRange(day, b.classList.contains('dp-quick')) : pick(day);
    }
    var move = b.getAttribute('data-move');
    cursor = plusMonths(cursor, Number(move));
    render();
    pop.querySelector('[data-move="' + move + '"]').focus({ preventScroll: true });
  });
  // While the last day is being chosen, the days it would cover light up under the mouse.
  pop.addEventListener('mouseover', function (e) {
    var over = anchor && e.target.closest('.dp-day');
    if (!over) return;
    pop.querySelectorAll('.dp-day').forEach(function (b) {
      b.classList.toggle('mid', isBetween(b.getAttribute('data-day'), anchor, over.getAttribute('data-day')));
    });
  });
  // Closed with only the first day picked: show that one day. The short wait is for someone who
  // closed it by clicking the To field, which opens it again.
  pop.addEventListener('toggle', function (e) {
    if (e.newState !== 'closed') return;
    if (!unsent) return sendTyped(input);
    sendTimer = setTimeout(function () { if (unsent && !isOpen()) sendRange(unsent, unsent[0].value, unsent[0].value); }, 400);
  });
  pop.addEventListener('keydown', function (e) {
    if (!e.target.classList.contains('dp-day')) return;
    var days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    var months = { PageUp: -1, PageDown: 1 }[e.key];
    if (!days && !months) return;
    e.preventDefault();
    var next = days ? plusDays(cursor, days) : plusMonths(cursor, months);
    if (!allowed(iso(next))) return;
    cursor = next;
    render();
    focusCursor();
  });
  // The popup is pinned to the screen, so it closes rather than drift away from its field.
  window.addEventListener('scroll', function (e) { if (input && e.target.contains(input)) close(); }, true);
  window.addEventListener('resize', close);
})();
