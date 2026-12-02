// Social Media Studio — small progressive enhancements. Every action is a normal form POST
// validated on the server; this script only opens the input modals and tidies controls.
(function () {
  function pad(n) { return String(n).padStart(2, '0'); }
  // Current date/time as "YYYY-MM-DDTHH:mm" in the PMS business time zone (the server reads
  // form times in that zone), falling back to the browser's own zone.
  function nowLocal(tz) {
    var d = new Date();
    if (tz && window.Intl) {
      try {
        var p = {};
        new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
          .formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
        return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute;
      } catch (e) { /* unknown zone: use the browser's */ }
    }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  var openModal = null;
  var returnFocus = null;
  function close() {
    if (openModal) openModal.classList.remove('open');
    openModal = null;
    if (returnFocus) returnFocus.focus();
    returnFocus = null;
  }

  document.addEventListener('click', function (e) {
    // Read-only detail modals (Content Sheet calendar): just show the modal with that id.
    var opener = e.target.closest('[data-sm-open]');
    if (opener) {
      var target = document.getElementById(opener.getAttribute('data-sm-open'));
      if (!target) return;
      // A card inside the day popup goes away with it, so focus returns to what opened that popup.
      var back = opener.closest('.modal-backdrop') ? returnFocus : opener;
      returnFocus = null;
      close();
      target.classList.add('open');
      openModal = target;
      returnFocus = back;
      target.querySelector('[data-close]').focus();
      return;
    }
    var trigger = e.target.closest('[data-sm-modal]');
    if (trigger) {
      e.preventDefault();
      var modal = document.getElementById('sm-modal-' + trigger.getAttribute('data-sm-modal'));
      if (!modal) return;
      var form = modal.querySelector('form');
      var d = trigger.dataset;
      form.setAttribute('action', d.url);
      form.reset();
      modal.querySelectorAll('[data-fill]').forEach(function (el) {
        var v = d[el.getAttribute('data-fill')];
        var prefix = el.getAttribute('data-prefix') || '';
        el.textContent = v ? prefix + v : (el.getAttribute('data-empty') || el.textContent);
      });
      modal.querySelectorAll('[data-fill-value]').forEach(function (el) { el.value = d[el.getAttribute('data-fill-value')] || ''; });
      modal.querySelectorAll('[data-fill-placeholder]').forEach(function (el) { el.placeholder = d[el.getAttribute('data-fill-placeholder')] || ''; });
      modal.querySelectorAll('[data-now]').forEach(function (el) { var n = nowLocal(el.getAttribute('data-tz')); el.value = n; el.max = n; });
      modal.querySelectorAll('[data-show-if]').forEach(function (el) { el.hidden = !d[el.getAttribute('data-show-if')]; });
      modal.querySelectorAll('[data-show-unless]').forEach(function (el) { el.hidden = !!d[el.getAttribute('data-show-unless')]; });
      modal.classList.add('open');
      openModal = modal;
      var first = modal.querySelector('input:not([type=hidden]):not([type=checkbox]), textarea');
      if (first) first.focus();
      return;
    }
    if (e.target.closest('[data-close]') || (openModal && e.target === openModal)) close();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });

  // Forms that need a confirmation (e.g. delete).
  document.addEventListener('submit', function (e) {
    var msg = (e.submitter && e.submitter.getAttribute('data-confirm')) || e.target.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  // Reporting period: presets submit straight away; "Custom" reveals the date inputs.
  document.querySelectorAll('[data-sm-range]').forEach(function (form) {
    var sel = form.querySelector('select[name=preset]');
    var custom = form.querySelector('.sm-range-custom');
    sel.addEventListener('change', function () {
      if (sel.value === 'custom') { custom.hidden = false; return; }
      form.submit();
    });
  });

  // Content Sheet: one Save for the whole month. Only changed cells are sent, so an old open tab cannot overwrite
  // what a colleague saved; rows redrawn after a refused Save (data-draft) are still unsaved, so they go again in full.
  var sheetForm = document.getElementById('sheet-save');
  if (sheetForm) {
    var cells = function () { return Array.prototype.filter.call(sheetForm.elements, function (el) { return el.name.indexOf('.') > 0; }); };
    var savedValue = function (el) {
      if (el.tagName !== 'SELECT') return el.defaultValue;
      var picked = Array.prototype.filter.call(el.options, function (o) { return o.defaultSelected; })[0];
      return (picked || el.options[0]).value;
    };
    var unsaved = function (el) { return el.value !== savedValue(el) || el.closest('tr').hasAttribute('data-draft'); };
    var unsavedRows = function () { return new Set(cells().filter(unsaved).map(function (el) { return el.closest('tr'); })); };
    var label = sheetForm.querySelector('[data-sheet-unsaved]');
    var refreshUnsaved = function () {
      var rows = unsavedRows();
      cells().forEach(function (el) { var tr = el.closest('tr'); tr.classList.toggle('sm-unsaved', rows.has(tr)); });
      label.textContent = rows.size ? rows.size + (rows.size === 1 ? ' row' : ' rows') + ' not saved yet' : '';
    };
    // If Save never arrives (logged out by the 12 hour limit or a server restart) the typing would be gone, so a copy
    // stays in this tab until the sheet next loads: anything the server did not store comes back as unsaved.
    var draftKey = 'sheet-draft:' + sheetForm.elements.pageId.value + ':' + sheetForm.elements.month.value;
    var sentCells = null;
    try { sentCells = JSON.parse(sessionStorage.getItem(draftKey)); sessionStorage.removeItem(draftKey); } catch (e) { /* no storage: no safety copy */ }
    if (sentCells) {
      var lost = cells().filter(function (el) { return el.name in sentCells && el.value.trim() !== sentCells[el.name].trim(); });
      lost.forEach(function (el) { el.value = sentCells[el.name]; });
      if (lost.length) {
        var notice = document.createElement('div');
        notice.className = 'sm-flash error';
        notice.setAttribute('role', 'alert');
        notice.textContent = 'Your last Save did not go through, usually because you were logged out. Your changes are back on this page. Click Save to store them.';
        var bar = sheetForm.closest('.sm-sheet-toolbar') || sheetForm;
        bar.parentNode.insertBefore(notice, bar);
      }
    }
    var submitting = false;
    document.addEventListener('input', refreshUnsaved);
    document.addEventListener('change', refreshUnsaved);
    sheetForm.addEventListener('formdata', function (e) {
      cells().forEach(function (el) { if (!unsaved(el)) e.formData.delete(el.name); });
    });
    sheetForm.addEventListener('submit', function (e) {
      // A second click while the first Save is on its way would add every new row twice.
      if (submitting) { e.preventDefault(); return; }
      submitting = true;
      setTimeout(function () { submitting = false; }, 5000);
      var typed = {};
      cells().filter(unsaved).forEach(function (el) { typed[el.name] = el.value; });
      try { sessionStorage.setItem(draftKey, JSON.stringify(typed)); } catch (err) { /* no storage: no safety copy */ }
    });
    // Coming back with the browser's Back button: the page is live again and restored values may differ.
    window.addEventListener('pageshow', function () { submitting = false; refreshUnsaved(); });
    // Other tabs, months and links would throw away what is typed, so the browser asks first.
    window.addEventListener('beforeunload', function (e) {
      if (!submitting && unsavedRows().size) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  // TV board: nobody can scroll a TV, so a team list too long for the screen moves by itself. Pauses under the mouse.
  var tvList = document.querySelector('.sm-tv-side');
  if (tvList && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var tvHold = 50; // ticks to wait at the top and the bottom of the list, about 3 seconds
    var tvMouseOver = false;
    tvList.addEventListener('mouseenter', function () { tvMouseOver = true; });
    tvList.addEventListener('mouseleave', function () { tvMouseOver = false; });
    setInterval(function () {
      var bottom = tvList.scrollHeight - tvList.clientHeight;
      if (bottom <= 0 || tvMouseOver) return;
      if (tvHold > 0) { tvHold--; return; }
      if (tvList.scrollTop >= bottom - 1) { tvList.scrollTop = 0; tvHold = 50; return; }
      tvList.scrollTop += 1;
      if (tvList.scrollTop >= bottom - 1) tvHold = 50;
    }, 60);
  }

  // TV board: 15 seconds of the board (calendar), then each slide in turn for its data-tv-secs
  // (followers 15, orders 30), repeating. A click on a slide goes back to the board.
  var tvSlides = document.querySelectorAll('[data-tv-slide]');
  var tvMain = document.querySelector('.sm-tv-main');
  if (tvSlides.length && tvMain) {
    var tvSeq = [null].concat(Array.prototype.slice.call(tvSlides)); // null = the board
    var tvAt = 0;
    var tvOrders = document.querySelector('[data-tv-orders]');
    var tvOrdersOk = false; // the orders slide is skipped until its numbers have arrived
    var tvLoadOrders = function () {
      if (!tvOrders) return;
      fetch('/content-sheet/orders.json').then(function (r) { return r.ok ? r.json() : Promise.reject(); }).then(function (o) {
        tvOrders.querySelectorAll('[data-o]').forEach(function (el) {
          var n = o[el.getAttribute('data-o')];
          el.textContent = typeof n === 'number' ? n.toLocaleString('en-IN') : '—';
        });
        tvOrdersOk = true;
      }).catch(function () { tvOrdersOk = false; });
    };
    var tvShow = function (slide) { // no slide = the board
      tvSlides.forEach(function (s) { s.hidden = s !== slide; });
      tvMain.hidden = !!slide;
    };
    var tvStep = function () {
      var slide = tvSeq[tvAt++ % tvSeq.length];
      if (slide === tvOrders && !tvOrdersOk) slide = tvSeq[tvAt++ % tvSeq.length];
      if (!slide) tvLoadOrders(); // fresh numbers once per round, ready before the orders slide comes up
      tvShow(slide);
      setTimeout(tvStep, (slide ? Number(slide.getAttribute('data-tv-secs')) || 15 : 15) * 1000);
    };
    tvSlides.forEach(function (s) { s.addEventListener('click', function () { tvShow(null); }); });
    tvStep();
  }

  // Live clock on the TV board.
  document.querySelectorAll('[data-clock]').forEach(function (el) {
    function tick() { el.textContent = new Date().toLocaleTimeString('en-GB'); }
    tick();
    setInterval(tick, 1000);
  });

  // Filter selects that apply immediately.
  document.querySelectorAll('[data-autosubmit]').forEach(function (el) {
    el.addEventListener('change', function () { el.form.submit(); });
  });

  // Optional date fields in the reel form.
  document.querySelectorAll('[data-toggle-field]').forEach(function (box) {
    var target = document.getElementById(box.getAttribute('data-toggle-field'));
    function sync() { if (target) { target.hidden = !box.checked; var input = target.querySelector('input'); if (input) input.disabled = !box.checked; } }
    box.addEventListener('change', sync);
    sync();
  });

  // ---------------------------------------------------------------- publishing slots
  // Suggestions only: the server recalculates the editing deadline (publish − 24h) on save.
  var DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  function pad2(n) { return String(n).padStart(2, '0'); }
  function toInputValue(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function parseInputValue(v) { var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || ''); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) : null; }
  function fmtSlot(t) { var p = t.split(':'), h = +p[0]; return (h % 12 || 12) + ':' + p[1] + ' ' + (h < 12 ? 'AM' : 'PM'); }
  function fmtWhen(d) { return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
  function slotsOn(week, day) {
    var cfg = week && week[DAY_KEYS[day.getDay()]];
    if (!cfg || !cfg.enabled) return [];
    return cfg.slots.map(function (t) { var p = t.split(':'); return { t: t, at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), +p[0], +p[1]) }; });
  }
  function nextSlot(week, after) {
    for (var i = 0; i <= 14; i++) {
      var day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i);
      var hit = slotsOn(week, day).filter(function (s) { return s.at > after; })[0];
      if (hit) return hit.at;
    }
    return null;
  }
  document.querySelectorAll('[data-sm-publish]').forEach(function (block) {
    var form = block.closest('form');
    var schedule = {};
    try { schedule = JSON.parse(block.getAttribute('data-schedule') || '{}'); } catch (e) { schedule = {}; }
    var input = block.querySelector('[data-publish-input]');
    var panel = block.querySelector('[data-slot-panel]');
    var preview = block.querySelector('[data-deadline-preview]');
    var box = form.querySelector('input[name=hasPublishAt]');
    var pageSel = form.querySelector('select[name=pageId]');
    var pageHidden = form.querySelector('input[type=hidden][name=pageId]');
    var shootInput = form.querySelector('input[name=shootAt]');
    var editDone = block.getAttribute('data-edit-done') === '1';
    function pageId() { return pageHidden ? pageHidden.value : pageSel.value; }
    function pageName() { var o = pageSel && pageSel.options[pageSel.selectedIndex]; return o ? o.text.replace(/\s*\(.*\)$/, '') : 'this page'; }
    function button(label, date) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'btn small outline'; b.textContent = label;
      b.addEventListener('click', function () { input.value = toInputValue(date); if (box && !box.checked) { box.checked = true; box.dispatchEvent(new Event('change')); } render(); });
      return b;
    }
    function render() {
      var week = schedule[pageId()];
      // "now" as wall-clock time in the PMS time zone, like the slot and input values.
      var now = parseInputValue(nowLocal(block.getAttribute('data-tz'))) || new Date();
      var shoot = parseInputValue(shootInput && shootInput.value) || now;
      // Until editing is done, a suggested slot must leave 24 h for editing after the shoot.
      var base = shoot > now ? shoot : now;
      var after = editDone ? now : new Date(base.getTime() + 24 * 3600000);
      panel.textContent = '';
      var hasAny = week && Object.keys(week).some(function (k) { return week[k].enabled && week[k].slots.length; });
      if (!hasAny) {
        panel.textContent = 'No publishing schedule is configured for ' + pageName() + ' — choose a time, or configure it in Settings → Publishing Schedule.';
      } else {
        var chosen = parseInputValue(input.value);
        var day = chosen || after;
        var todays = slotsOn(week, day);
        var line = document.createElement('div');
        line.className = 'sm-slot-line';
        line.appendChild(document.createTextNode(todays.length ? 'Slots on ' + day.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) + ': ' : 'No publishing slot on ' + day.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) + '. '));
        todays.forEach(function (s) { line.appendChild(button(fmtSlot(s.t), s.at)); });
        panel.appendChild(line);
        var next = nextSlot(week, after);
        var line2 = document.createElement('div');
        line2.className = 'sm-slot-line';
        if (next) { line2.appendChild(document.createTextNode('Next suitable ' + pageName() + ' slot' + (editDone ? '' : ' (leaves 24 h for editing after the shoot)') + ': ' + fmtWhen(next) + ' ')); line2.appendChild(button('Use this slot', next)); }
        else line2.textContent = 'No upcoming slot in the next two weeks.';
        panel.appendChild(line2);
      }
      var pub = box && !box.checked ? null : parseInputValue(input.value);
      if (!pub) { preview.textContent = 'No publishing time → no editing deadline yet. Editing must be completed 24 hours before the publishing time once it is set.'; return; }
      var dl = new Date(pub.getTime() - 24 * 3600000);
      preview.innerHTML = '';
      preview.appendChild(document.createTextNode('Editing deadline: '));
      var b = document.createElement('b'); b.textContent = fmtWhen(dl); preview.appendChild(b);
      preview.appendChild(document.createTextNode(' (24 hours before publishing)'));
      if (dl <= now) { var w = document.createElement('b'); w.className = 'red-txt'; w.textContent = ' — already passed: editing would be overdue immediately'; preview.appendChild(w); }
    }
    [input, pageSel, shootInput, box].forEach(function (el) { if (el) { el.addEventListener('change', render); el.addEventListener('input', render); } });
    render();
  });

  // ---------------------------------------------------------------- weekly schedule editor
  document.addEventListener('click', function (e) {
    var add = e.target.closest('[data-add-slot]');
    if (add) {
      var list = add.parentNode.querySelector('[data-slot-list]');
      var tpl = document.createElement('span');
      tpl.className = 'sm-slot';
      tpl.innerHTML = '<input type="time" name="' + add.getAttribute('data-add-slot') + '_slots" required aria-label="Publishing time"><button type="button" class="sm-slot-x" data-remove-slot aria-label="Remove this slot">×</button>';
      list.appendChild(tpl);
      tpl.querySelector('input').focus();
      var en = add.closest('tr').querySelector('input[type=checkbox]');
      if (en) en.checked = true;
      return;
    }
    var rm = e.target.closest('[data-remove-slot]');
    if (rm) rm.closest('.sm-slot').remove();
  });

  // ---------------------------------------------------------------- Manage reels (bulk select)
  document.querySelectorAll('[data-bulk-form]').forEach(function (form) {
    var all = form.querySelector('[data-select-all]');
    var boxes = form.querySelectorAll('[data-row-check]');
    var label = form.querySelector('[data-selected-count]');
    function sync() {
      var n = 0;
      boxes.forEach(function (b) { if (b.checked) n++; });
      if (label) label.textContent = n + ' selected';
      if (all) { all.checked = n > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
      form.querySelectorAll('button[type=submit]').forEach(function (btn) { btn.disabled = n === 0; });
    }
    if (all) all.addEventListener('change', function () { boxes.forEach(function (b) { b.checked = all.checked; }); sync(); });
    boxes.forEach(function (b) { b.addEventListener('change', sync); });
    sync();
  });

  // Close the notifications panel when clicking elsewhere.
  document.addEventListener('click', function (e) {
    document.querySelectorAll('details.sm-notif[open]').forEach(function (d) { if (!d.contains(e.target)) d.removeAttribute('open'); });
  });
})();
