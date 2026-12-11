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

// "2 days", "5 hours", "1 minute"
function span(ms) {
  const mins = Math.max(1, Math.round(ms / 60000));
  const [n, unit] = mins < 60 ? [mins, 'minute'] : mins < 1440 ? [Math.round(mins / 60), 'hour'] : [Math.round(mins / 1440), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

function whenLabel(a, state) {
  const until = (s) => new Date(s) - Date.now();
  if (state === 'scheduled') return `Starts in ${span(until(a.startAt))}`;
  return state === 'live' ? `Ends in ${span(until(a.endAt))}` : `Ended ${span(-until(a.endAt))} ago`;
}

const STATES = ['live', 'scheduled', 'ended'];

// Every announcement with its state right now: live first, then scheduled, then ended (newest first in each).
function listAnnouncements(db, now = nowInput()) {
  return (db.announcements || []).map((a) => {
    const state = a.endAt <= now ? 'ended' : a.startAt > now ? 'scheduled' : 'live';
    return Object.assign({}, a, {
      state,
      startLabel: timeLabel(a.startAt),
      endLabel: timeLabel(a.endAt),
      whenLabel: whenLabel(a, state)
    });
  }).sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || b.startAt.localeCompare(a.startAt));
}

const liveAnnouncements = (db) => listAnnouncements(db).filter((a) => a.state === 'live');

module.exports = { listAnnouncements, liveAnnouncements, isTime, nowInput };
