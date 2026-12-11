// One business time zone for every date the PMS reads, shows or compares (form times like
// "2026-10-25T18:00", "today", publishing slots, deadlines), whatever the host's own setting —
// e.g. a cloud server running in UTC. Set PMS_TIMEZONE to change it. Must run before any Date use.
process.env.TZ = process.env.PMS_TIMEZONE || 'Asia/Kolkata';

const express = require('express');
const session = require('express-session');
const path = require('path');
const crypto = require('crypto');

const { load, save, seedAdminIfNeeded, todayStr } = require('./db');
const { topDateStr, dateBadge, dashboardPathForRole } = require('./utils');
const { birthdayParties, partyLine } = require('./lib/birthdays');
const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const employeeRoutes = require('./routes/employee');
const viewerRoutes = require('./routes/viewer');
const birthdayRoutes = require('./routes/birthday');
const socialRoutes = require('./routes/social');
const { getStudio } = require('./lib/studio/store');
const { resolveActor, canSeeSheet } = require('./lib/studio/permissions');
const { STUDIO_NAV } = require('./lib/studio/nav');
const instagram = require('./lib/studio/instagram');
const youtube = require('./lib/studio/youtube');
const posts = require('./lib/studio/posts');
const T = require('./lib/tasks');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
// Without this every task card's template is read and compiled again on every click.
// After editing a file in views/, restart the server to see the change.
app.enable('view cache');

// Appends `task=<id>` to a page URL (path + querystring) so a list page reopens
// the task detail slide-over pointed at that task.
app.locals.taskUrl = (base, id) => base + (base.includes('?') ? '&' : '?') + 'task=' + id;
app.locals.studioNav = STUDIO_NAV;
app.locals.partyLine = partyLine;

app.use(express.urlencoded({ extended: true }));
// `back` is where a form redirects after saving. Only a path on this site is allowed, so a
// crafted form can't bounce a logged-in user to another website.
app.use((req, res, next) => {
  const back = req.body && req.body.back;
  if (back !== undefined && (typeof back !== 'string' || !/^\/(?![/\\])/.test(back))) delete req.body.back;
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
// A new upload always gets a new address, so browsers may keep the old ones.
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { maxAge: '30d', immutable: true }));
app.use(
  session({
    secret: 'pms-secret-key-change-me',
    resave: false,
    saveUninitialized: false,
    // sameSite: another website can't submit our forms using a logged-in user's session.
    cookie: { maxAge: 1000 * 60 * 60 * 12, sameSite: 'lax' } // 12 hours
  })
);

// The session keeps the name from login time, so a profile rename wouldn't show until the
// user logged in again. Re-read it from the users list on each request instead.
// Also decides whether the sidebar shows the Social Media Studio link for this user, and gives
// admins the Instagram access-token reminders (popup once a day + banner until fixed).
app.use((req, res, next) => {
  res.locals.studioAccess = false;
  res.locals.sheetAccess = false;
  res.locals.igAlerts = [];
  res.locals.birthdays = [];
  res.locals.bellAlerts = [];
  res.locals.hasNewComment = (t) => T.hasNewComment(t, req.session.userId);
  if (req.session.userId) {
    const db = load();
    const user = db.users.find((u) => u.id === req.session.userId);
    // A deactivated or removed account is logged out on its next click, not when the session expires.
    if (!user || !user.active) return req.session.destroy(() => res.redirect('/login'));
    req.session.name = user.name;
    // Today's birthdays: the party on the dashboards and the TV board slide.
    res.locals.birthdays = birthdayParties(db, todayStr());
    // Opening a task (?task=<id>) marks its new comment / admin change as seen.
    if (req.method === 'GET' && req.query.task && /^\/(admin|employee)\//.test(req.path)) {
      const opened = db.tasks.find((t) => t.id === Number(req.query.task));
      if (opened && T.markSeen(opened, user.id)) save(db);
    }
    res.locals.bellAlerts = T.bellAlerts(db, user.id, req.session.role);
    const studio = getStudio(db);
    const actor = user ? resolveActor(studio, user) : null;
    res.locals.studioAccess = !!(actor && actor.canView && (actor.isManager || studio.settings.teamAccess));
    res.locals.sheetAccess = canSeeSheet(studio, user, actor);
    if (user && user.role === 'admin' && user.active) {
      res.locals.igAlerts = instagram.tokenAlerts(studio);
      if (res.locals.igAlerts.length) {
        if (!req.session.studioCsrf) req.session.studioCsrf = crypto.randomBytes(24).toString('hex');
        res.locals.igCsrf = req.session.studioCsrf;
        res.locals.igPopup = req.session.igReminderDismissed !== new Date().toDateString();
      }
    }
  }
  next();
});

app.use((req, res, next) => {
  res.locals.role = req.session.role;
  res.locals.name = req.session.name;
  res.locals.userId = req.session.userId;
  res.locals.roleLabel = req.session.role === 'admin' ? 'Admin' : req.session.role === 'viewer' ? 'Viewer' : 'Team Member';
  res.locals.path = req.path;
  res.locals.todayIso = todayStr();
  res.locals.topDate = topDateStr();
  res.locals.dateBadge = dateBadge();
  next();
});

app.get('/', (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  res.redirect(dashboardPathForRole(req.session.role));
});

app.use('/', authRoutes);
app.use('/admin', adminRoutes);
app.use('/employee', employeeRoutes);
app.use('/viewer', viewerRoutes);
app.use('/birthday', birthdayRoutes);
app.use('/social-media', socialRoutes);
app.use('/content-sheet', socialRoutes.sheet);

seedAdminIfNeeded();

// Daily Instagram follower sync for connected Studio pages (no-op until a page is connected).
instagram.startScheduler({ loadDb: load, saveDb: save, getStudio });
// YouTube subscriber sync for the four channels (no-op until an API key is saved).
youtube.startScheduler({ loadDb: load, saveDb: save, getStudio });
// Post numbers (views, likes, comments) for the Top Posts screen and TV slide.
posts.startScheduler({ loadDb: load, saveDb: save, getStudio });

app.listen(PORT, () => {
  console.log(`PMS running at http://localhost:${PORT}`);
});
