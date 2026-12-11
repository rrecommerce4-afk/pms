const { formatIsoDate } = require('../utils');

// Times are kept as the form sends them ("2026-12-11T18:30", business time zone), so they compare as text.
function nowInput(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const isTime = (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) && !isNaN(new Date(s));

function timeLabel(s) {
  return `${formatIsoDate(s.slice(0, 10))}, ${new Date(s).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

const STATES = ['live', 'scheduled', 'ended'];

// Every announcement with its state right now: live first, then scheduled, then ended (newest first in each).
function listAnnouncements(db, now = nowInput()) {
  return (db.announcements || []).map((a) => Object.assign({}, a, {
    state: a.endAt <= now ? 'ended' : a.startAt > now ? 'scheduled' : 'live',
    startLabel: timeLabel(a.startAt),
    endLabel: timeLabel(a.endAt)
  })).sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || b.startAt.localeCompare(a.startAt));
}

const liveAnnouncements = (db) => listAnnouncements(db).filter((a) => a.state === 'live');

module.exports = { listAnnouncements, liveAnnouncements, isTime, nowInput };
