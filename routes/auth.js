const express = require('express');
const bcrypt = require('bcryptjs');
const { load, save, todayStr } = require('../db');
const { dashboardPathForRole, formatIsoDate, addDays } = require('../utils');
const { requireLogin } = require('../middleware/auth');
const T = require('../lib/tasks');

const router = express.Router();

router.get('/login', (req, res) => {
  if (req.session.userId) {
    return res.redirect(dashboardPathForRole(req.session.role));
  }
  res.render('login', { error: null });
});

router.post('/login', (req, res) => {
  const { email, password } = req.body;
  const db = load();
  const user = db.users.find((u) => u.email.toLowerCase() === String(email || '').toLowerCase() && u.active);

  if (!user || !bcrypt.compareSync(password || '', user.passwordHash)) {
    return res.render('login', { error: 'Invalid email or password' });
  }

  req.session.userId = user.id;
  req.session.role = user.role;
  req.session.name = user.name;

  res.redirect(dashboardPathForRole(user.role));
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// Leaderboard: everyone who gets tasks (team members and admins), open to every logged-in user.
router.get('/leaderboard', requireLogin, (req, res) => {
  const db = load();
  const user = db.users.find((u) => u.id === req.session.userId);
  if (!user) return res.redirect('/login');
  require('./social').sidebarLocals(res, db, user); // required here: social.js is loaded after this file
  res.render('leaderboard', {
    crumb: 'Leaderboard',
    rows: T.leaderboard(db.tasks, db.users.filter((u) => u.active && u.role !== 'viewer'), todayStr(), (id) => T.streakOffDays(db, id))
  });
});

// My Profile: a page with its own look, opened from the sidebar by the full-screen "warp" intro.
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const PROFILE_TEXT = { phone: 20, emergencyName: 60, emergencyPhone: 20, address: 200 };

router.get('/profile', requireLogin, (req, res) => {
  const db = load();
  const user = db.users.find((u) => u.id === req.session.userId);
  if (!user) return res.redirect('/login');
  const mine = db.tasks.filter((t) => t.assignedTo === user.id);
  const today = todayStr();
  const stats = T.streakStats(mine, today, T.streakOffDays(db, user.id));
  // Cricket-style career table. MAT = days with a finished task, RUNS = tasks finished,
  // HS = most in one day, AVG = runs per day played.
  const counts = T.completionCounts(mine);
  const careerRow = (label, from) => {
    const days = Object.keys(counts).filter((d) => d >= from).map((d) => counts[d]);
    const runs = days.reduce((a, b) => a + b, 0);
    return { label, mat: days.length, runs, hs: days.length ? Math.max(...days) : 0, avg: days.length ? (runs / days.length).toFixed(1) : '–' };
  };
  const doneCount = mine.filter((t) => t.status === 'completed').length;
  res.render('profile', {
    user, stats, BLOOD_GROUPS, doneCount,
    career: [careerRow('This week', addDays(today, -6)), careerRow('This month', today.slice(0, 7) + '-01'), careerRow('All time', '')],
    notOut: mine.length - doneCount,
    strikeRate: mine.length ? Math.round((doneCount / mine.length) * 100) : 0,
    birthdayLabel: user.birthday ? formatIsoDate(user.birthday) : '',
    backUrl: dashboardPathForRole(user.role),
    saved: req.query.saved === '1'
  });
});

// Each person fills in their own details; name, email and role stay with the admin.
router.post('/profile', requireLogin, (req, res) => {
  const db = load();
  const user = db.users.find((u) => u.id === req.session.userId);
  if (!user) return res.redirect('/login');
  Object.keys(PROFILE_TEXT).forEach((k) => { user[k] = String(req.body[k] || '').trim().slice(0, PROFILE_TEXT[k]); });
  user.bloodGroup = BLOOD_GROUPS.includes(req.body.bloodGroup) ? req.body.bloodGroup : '';
  user.gender = ['male', 'female'].includes(req.body.gender) ? req.body.gender : '';
  user.birthday = /^\d{4}-\d{2}-\d{2}$/.test(req.body.birthday || '') ? req.body.birthday : '';
  save(db);
  res.redirect('/profile?saved=1');
});

module.exports = router;
