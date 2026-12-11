const express = require('express');
const { load, save, todayStr } = require('../db');
const { requireLogin } = require('../middleware/auth');
const { birthdayParties } = require('../lib/birthdays');

const router = express.Router();
router.use(requireLogin);

// The party as it stands now, for one birthday person (the open party asks again every few seconds).
function sendRoom(req, res, db) {
  const b = birthdayParties(db, todayStr()).find((p) => p.id === Number(req.params.id));
  if (!b) return res.status(404).send('No birthday today');
  res.render('partials/birthday-room', { b });
}

router.get('/:id', (req, res) => sendRoom(req, res, load()));

// One wish per teammate: sending again changes it.
router.post('/:id/wish', (req, res) => {
  const db = load();
  const toId = Number(req.params.id);
  const fromId = req.session.userId;
  const text = typeof req.body.text === 'string' ? req.body.text.trim().slice(0, 200) : '';
  const today = todayStr();
  if (!text || toId === fromId) return res.status(400).send('Bad wish');
  if (!birthdayParties(db, today).some((p) => p.id === toId)) return res.status(404).send('No birthday today');
  db.birthdayWishes = db.birthdayWishes || [];
  const old = db.birthdayWishes.find((w) => w.toId === toId && w.fromId === fromId && w.date === today);
  if (old) old.text = text;
  else db.birthdayWishes.push({ toId, fromId, date: today, text, loved: false });
  save(db);
  sendRoom(req, res, db);
});

// The birthday person thanks one teammate (from) or, with none named, everybody.
router.post('/:id/thanks', (req, res) => {
  const me = req.session.userId;
  if (Number(req.params.id) !== me) return res.status(403).send('Forbidden');
  const db = load();
  (db.birthdayWishes || []).forEach((w) => {
    if (w.toId === me && w.date === todayStr() && (!req.body.from || w.fromId === Number(req.body.from))) w.loved = true;
  });
  save(db);
  sendRoom(req, res, db);
});

module.exports = router;
