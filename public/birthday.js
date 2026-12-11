// The birthday party: opens full screen from the dashboard banner or the top bar. Teammates send a wish and
// light a candle; the birthday person turns on the lights, blows out the candles and thanks the team.
// Songs come from the sound player in views/partials/footer.ejs (pmsPlay / pmsStop).
(function () {
  var party = document.getElementById('bdParty');
  if (!party) return;
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var preview = party.hasAttribute('data-preview');
  var timer;

  // ---- Confetti and party foam, drawn on one canvas over the party ----
  var canvas = party.querySelector('canvas'), g = canvas.getContext('2d'), bits = [], drawing = false;
  var COLORS = ['#FFB81C', '#FF8A1F', '#FF9EC4', '#FFF4DC', '#7CC79A', '#C9155F'];
  // dir: 0 = up from (x, y), 1 = towards the right, -1 = towards the left.
  function fly(x, y, count, dir, foam) {
    if (calm) return;
    for (var i = 0; i < count; i++) {
      var speed = foam ? 8 + Math.random() * 24 : 4 + Math.random() * 14;
      var angle = dir ? -Math.PI / 4 + (Math.random() - 0.5) * 0.9 : -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
      bits.push({
        x: x, y: y, vx: Math.cos(angle) * speed * (dir || 1), vy: Math.sin(angle) * speed * 1.15, foam: foam,
        size: foam ? 8 + Math.random() * 20 : 5 + Math.random() * 6, spin: Math.random() * 6, turn: (Math.random() - 0.5) * 0.3,
        color: COLORS[i % COLORS.length], life: 1, fade: (foam ? 0.009 : 0.006) + Math.random() * 0.005
      });
    }
    if (!drawing) { drawing = true; requestAnimationFrame(draw); }
  }
  function draw() {
    if (canvas.width !== party.clientWidth) canvas.width = party.clientWidth;
    if (canvas.height !== party.clientHeight) canvas.height = party.clientHeight;
    g.clearRect(0, 0, canvas.width, canvas.height);
    bits = bits.filter(function (b) { return b.life > 0 && b.y < canvas.height + 40; });
    bits.forEach(function (b) {
      b.vy += b.foam ? 0.16 : 0.24; b.vx *= 0.985; b.vy *= 0.985; b.x += b.vx; b.y += b.vy; b.spin += b.turn; b.life -= b.fade;
      g.save();
      g.globalAlpha = Math.min(1, Math.max(0, b.life) * 2);
      g.translate(b.x, b.y);
      if (b.foam) {
        g.fillStyle = '#fff';
        g.beginPath();
        g.arc(0, 0, b.size * (1.2 - b.life * 0.5), 0, 6.283);
        g.fill();
      } else {
        g.rotate(b.spin);
        g.fillStyle = b.color;
        g.fillRect(-b.size / 2, -b.size, b.size, b.size * 1.7 * Math.abs(Math.cos(b.spin * 2)) + 1);
      }
      g.restore();
    });
    drawing = bits.length > 0 && party.open;
    if (drawing) requestAnimationFrame(draw);
  }
  function fromBothSides(count, foam) {
    fly(0, party.clientHeight * 0.75, count, 1, foam);
    fly(party.clientWidth, party.clientHeight * 0.75, count, -1, foam);
  }
  function sound(name) {
    if (window.pmsStop) window.pmsStop();
    if (window.pmsPlay) window.pmsPlay(name);
  }

  // ---- Keeping the cake and the wishes up to date ----
  function boxOf(id) { return party.querySelector('[data-bd-room-box="' + id + '"]'); }
  function shownBox() { return party.querySelector('[data-bd-room-box]:not([hidden])'); }
  // Puts a fresh copy of the room in, leaving alone whatever is being typed.
  function update(id, html) {
    var fresh = new DOMParser().parseFromString(html, 'text/html'), box = boxOf(id);
    box.querySelectorAll('[data-bd-live]').forEach(function (part) {
      var next = fresh.querySelector('[data-bd-live="' + part.getAttribute('data-bd-live') + '"]');
      if (next && next.innerHTML !== part.innerHTML) part.innerHTML = next.innerHTML;
    });
    // The dashboard banner shows the first cake.
    if (box !== party.querySelector('[data-bd-room-box]')) return;
    document.querySelector('[data-bd-cake]').innerHTML = box.querySelector('[data-bd-live="cake"]').innerHTML;
    if (party.hasAttribute('data-me') || party.querySelectorAll('[data-bd-room-box]').length === 1) {
      document.querySelector('[data-bd-line]').textContent = fresh.querySelector('[data-room]').getAttribute('data-line');
    }
  }
  function ask(id, action, data) {
    return fetch('/birthday/' + id + action, data ? { method: 'POST', body: new URLSearchParams(data) } : {}).then(function (r) {
      if (r.redirected || !r.ok) throw new Error('Not saved');
      return r.text();
    }).then(function (html) { update(id, html); });
  }
  function refresh() {
    if (preview || document.hidden) return;
    var id = shownBox().getAttribute('data-bd-room-box');
    ask(id, '').catch(function () {}); // the next try may work
  }

  // ---- Opening and closing ----
  function open() {
    if (!party.open) party.showModal();
    clearInterval(timer);
    timer = setInterval(refresh, 12000);
    refresh();
  }
  function celebrate() {
    open();
    sound('birthday');
    fromBothSides(90);
  }
  function seen() { try { localStorage.setItem('pmsBdayParty', party.getAttribute('data-me') + ' ' + new Date().toDateString()); } catch (e) {} }
  party.addEventListener('close', function () {
    clearInterval(timer);
    bits = [];
    party.classList.remove('is-dark');
    if (party.hasAttribute('data-me') && !preview) seen();
    if (window.pmsStop) window.pmsStop();
  });
  document.querySelectorAll('[data-bd-open]').forEach(function (b) { b.addEventListener('click', celebrate); });

  party.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) {
      if (!e.target.closest('.bd-panel') && !party.classList.contains('is-dark')) {
        fly(e.clientX, e.clientY, 45, 0);
        if (window.pmsTone) window.pmsTone(500 + Math.random() * 600);
      }
      return;
    }
    var box = b.closest('[data-bd-room-box]'), at = b.getBoundingClientRect();
    if (b.hasAttribute('data-bd-close')) party.close();
    else if (b.hasAttribute('data-bd-lights')) {
      party.classList.remove('is-dark');
      celebrate();
      party.querySelector('[data-bd-blow]').focus();
    } else if (b.hasAttribute('data-bd-blow')) {
      var out = box.firstElementChild.classList.toggle('blown');
      b.textContent = out ? '🕯️ Light them again' : '🌬️ Blow out the candles';
      sound(out ? 'saved' : 'birthday');
      if (out) { fromBothSides(70, true); fromBothSides(110); }
    } else if (b.hasAttribute('data-bd-tab')) {
      party.querySelectorAll('[data-bd-tab]').forEach(function (t) {
        t.setAttribute('aria-pressed', String(t === b));
        boxOf(t.getAttribute('data-bd-tab')).hidden = t !== b;
      });
      refresh();
    } else if (b.hasAttribute('data-bd-chip')) {
      var text = box.querySelector('textarea');
      text.value = b.getAttribute('data-bd-chip');
      text.focus();
    } else if (b.hasAttribute('data-bd-thanks')) {
      b.classList.add('on');
      fly(at.left + at.width / 2, at.top, 24, 0);
      sound('done');
      if (!preview) ask(box.getAttribute('data-bd-room-box'), '/thanks', { from: b.getAttribute('data-bd-thanks') }).catch(function () { b.classList.remove('on'); });
    }
  });

  party.addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.target, send = form.querySelector('[type="submit"]'), msg = form.querySelector('.bd-msg');
    send.disabled = true;
    msg.textContent = '';
    ask(form.closest('[data-bd-room-box]').getAttribute('data-bd-room-box'), '/wish', { text: form.elements.text.value }).then(function () {
      msg.textContent = 'Your candle is lit!';
      send.textContent = 'Change my wish';
      sound('done');
      fromBothSides(80);
      document.querySelectorAll('[data-bd-open]').forEach(function (b) { b.textContent = '🎂 See the party'; });
    }).catch(function () {
      msg.textContent = 'Your wish was not sent. Check the internet and try again.';
    }).then(function () { send.disabled = false; });
  });

  // ---- The birthday person's first visit of the day: the party waits in the dark ----
  if (party.hasAttribute('data-me')) {
    var last = '';
    try { last = localStorage.getItem('pmsBdayParty'); } catch (e) {}
    if (preview || last !== party.getAttribute('data-me') + ' ' + new Date().toDateString()) {
      party.classList.add('is-dark');
      open();
      party.querySelector('[data-bd-lights]').focus();
    }
  }
})();
