const express = require('express');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const { load, save, todayStr, logActivity, uniqueSlug, BADGE_COLORS } = require('../db');
const { requireAdmin } = require('../middleware/auth');
const T = require('../lib/tasks');
const { formatIsoDate, firstName } = require('../utils');
const upload = require('../lib/upload');
const { registerTodoRoutes } = require('../lib/todos');
const { listAnnouncements, liveAnnouncements, isTime, nowInput } = require('../lib/announcements');

const router = express.Router();
router.use(requireAdmin);

function queryFilters(req) {
  return Object.assign({
    q: (req.query.q || '').trim(),
    due: req.query.due || 'all',
    employee: req.query.employee || 'all',
    view: req.query.view === 'kanban' ? 'kanban' : 'list'
  }, T.dayRange(req.query));
}

// Current page's path + querystring (minus `task`) — used to reopen the detail panel
// on the right page/filter state after a form action redirects back.
function pageUrl(req) {
  const params = new URLSearchParams();
  ['q', 'due', 'date', 'from', 'to', 'employee', 'view'].forEach((k) => { if (req.query[k]) params.set(k, req.query[k]); });
  const qs = params.toString();
  return req.baseUrl + req.path + (qs ? '?' + qs : '');
}

// Calendar page keeps its own querystring shape (month + employee, no search/due/view).
function calendarPageUrl(req) {
  const params = new URLSearchParams();
  if (req.query.month) params.set('month', req.query.month);
  if (req.query.employee) params.set('employee', req.query.employee);
  const qs = params.toString();
  return req.baseUrl + req.path + (qs ? '?' + qs : '');
}

function loadCommon() {
  const db = load();
  const today = todayStr();
  const employees = db.users.filter((u) => u.role === 'employee' && u.active);
  const decorated = T.decorateAll(db.tasks, db.users, today);
  return { db, today, employees, decorated };
}

function openTask(req, db, today) {
  const taskId = req.query.task ? Number(req.query.task) : null;
  if (!taskId) return null;
  const task = db.tasks.find((t) => t.id === taskId);
  return task ? T.decorate(task, db.users, today) : null;
}

// nav badge counts, needed on every admin page's sidebar
router.use((req, res, next) => {
  const db = load();
  res.locals.navCounts = {
    all: db.tasks.length,
    review: db.tasks.filter((t) => t.status === 'review').length,
    myTasks: db.tasks.filter((t) => t.assignedTo === req.session.userId).length,
    leave: (db.streakRequests || []).filter((r) => r.status === 'pending').length
  };
  // Who a task can be assigned to: active team members plus admins (admin names come first).
  res.locals.assignees = db.users
    .filter((u) => u.active && (u.role === 'admin' || u.role === 'employee'))
    .sort((a, b) => (a.role === b.role ? 0 : a.role === 'admin' ? -1 : 1));
  next();
});

router.get('/dashboard', (req, res) => {
  const { db, today, employees, decorated } = loadCommon();
  const filters = queryFilters(req);
  const filtered = T.filterTasks(decorated, filters, today);
  const summary = T.summaryCards(decorated, employees.length);
  const attention = decorated.filter((t) => t.overdue || t.status === 'blocked' || t.status === 'review');
  const milestones = T.milestoneTasks(decorated);
  const workload = T.workloadData(decorated, employees).slice(0, 4);
  const activity = (db.activity || []).slice(0, 6).map((a) => ({ text: a.text, time: T.formatRelativeTime(a.time) }));

  res.render('admin-dashboard', {
    crumb: 'Dashboard', heading: 'Dashboard',
    announcements: liveAnnouncements(db),
    filters, pageUrl: pageUrl(req), employees,
    summary, attention, milestones, filtered, workload, activity,
    detailTask: openTask(req, db, today),
    showSearch: true, showFilters: true, showCreateButton: true, searchPlaceholder: 'Search tasks...'
  });
});

router.get('/tasks', (req, res) => {
  const { db, today, employees, decorated } = loadCommon();
  const filters = queryFilters(req);
  const filtered = T.taskCards(decorated, filters, today, db.holidays);

  res.render('admin-tasks', {
    crumb: 'All Tasks', heading: 'All Tasks',
    filters, pageUrl: pageUrl(req), employees, filtered, todayIso: today,
    detailTask: openTask(req, db, today),
    showSearch: true, showFilters: true, showCreateButton: true, searchPlaceholder: 'Search tasks...'
  });
});

// Tasks assigned to the logged-in admin (admins can be assigned work like anyone else).
router.get('/my-tasks', (req, res) => {
  const { db, today, decorated } = loadCommon();
  const { q, view, from, to } = queryFilters(req);
  const filters = { q, view, from, to };
  const mine = decorated.filter((t) => t.assignedTo === req.session.userId);
  const filtered = T.taskCards(mine, filters, today, db.holidays);

  res.render('admin-my-tasks', {
    crumb: 'My Tasks', heading: 'My Tasks',
    filters, pageUrl: pageUrl(req), filtered, todayIso: today,
    groups: T.groupByRecurrence(filtered),
    detailTask: openTask(req, db, today),
    showSearch: true, searchPlaceholder: 'Search my tasks...', showCreateButton: true
  });
});

router.get('/review', (req, res) => {
  const { db, today, employees, decorated } = loadCommon();
  const filters = T.dayRange(req.query);
  const filtered = T.filterTasks(decorated, filters, today).filter((t) => t.status === 'review');

  res.render('admin-review', {
    crumb: 'Review & Approval', heading: 'Review & Approval',
    filters, pageUrl: pageUrl(req), filtered, employees,
    detailTask: openTask(req, db, today),
    showCreateButton: true
  });
});

router.get('/calendar', (req, res) => {
  const { db, today, employees, decorated } = loadCommon();
  const employeeFilter = req.query.employee || 'all';
  const tasksForCalendar = employeeFilter === 'all'
    ? decorated
    : decorated.filter((t) => String(t.assignedTo) === String(employeeFilter));

  res.render('admin-calendar', {
    crumb: 'Calendar', heading: 'Calendar',
    calendar: T.buildMonthCalendar(tasksForCalendar, req.query.month, today),
    employees, employeeFilter, todayIsoMonth: today.slice(0, 7),
    pageUrl: calendarPageUrl(req),
    detailTask: openTask(req, db, today),
    showCreateButton: true
  });
});

// Days a Daily task was left incomplete (recorded by catchUpDailyTask when the day rolled over).
router.get('/missed', (req, res) => {
  const { db, today, employees, decorated } = loadCommon();
  const employeeFilter = req.query.employee || 'all';
  const { from, to } = T.dayRange(req.query);
  const days = !from && !to && ['7', '30', '90'].includes(req.query.days) ? Number(req.query.days) : 0;
  const rows = T.missedDailyEntries(decorated, { employee: employeeFilter, days, from, to, holidays: db.holidays || [] }, today);

  res.render('admin-missed', {
    crumb: 'Missed Tasks', heading: 'Missed Daily Tasks',
    rows, byEmployee: T.missedByEmployee(rows),
    employees, employeeFilter, days, filters: { from, to, employee: employeeFilter },
    holidays: (db.holidays || []).slice().sort().reverse().map((h) => ({ date: h, label: formatIsoDate(h) })),
    trackingSince: formatIsoDate(db.missedTrackingStart || today),
    pageUrl: pageUrl(req),
    showCreateButton: true
  });
});

// Work that was finished, but after its day.
router.get('/late', (req, res) => {
  const { today, employees, decorated } = loadCommon();
  const employeeFilter = req.query.employee || 'all';
  const { from, to } = T.dayRange(req.query);
  const days = !from && !to && ['7', '30', '90'].includes(req.query.days) ? Number(req.query.days) : 0;
  const rows = T.lateEntries(decorated, { employee: employeeFilter, days, from, to }, today);

  res.render('admin-late', {
    crumb: 'Late Tasks', heading: 'Late Tasks',
    rows, byEmployee: T.missedByEmployee(rows),
    employees, employeeFilter, days, filters: { from, to, employee: employeeFilter },
    pageUrl: pageUrl(req),
    showCreateButton: true
  });
});

// Holidays are off days: a Daily task left undone on one isn't counted as missed.
router.post('/holidays', (req, res) => {
  const db = load();
  const date = (req.body.date || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && !(db.holidays || []).includes(date)) {
    db.holidays = (db.holidays || []).concat(date);
    save(db);
  }
  res.redirect('/admin/missed');
});

router.post('/holidays/delete', (req, res) => {
  const db = load();
  db.holidays = (db.holidays || []).filter((h) => h !== req.body.date);
  save(db);
  res.redirect('/admin/missed');
});

registerTodoRoutes(router);

router.get('/workload', (req, res) => {
  const { employees, decorated } = loadCommon();
  res.render('admin-workload', {
    crumb: 'Team Workload', heading: 'Team Workload',
    workload: T.workloadData(decorated, employees), pageUrl: pageUrl(req), employees,
    showCreateButton: true
  });
});

// End-of-day view: per employee, what got done today, what is still open or missed,
// what is planned for tomorrow, plus their streak and last-7-days score.
router.get('/day', (req, res) => {
  const { db, today, employees, decorated } = loadCommon();
  res.render('admin-day', {
    crumb: 'Daily Summary', heading: 'Daily Summary',
    rows: T.daySummary(decorated, employees, today, (id) => T.streakOffDays(db, id)),
    leaveRequests: (db.streakRequests || []).filter((r) => r.status === 'pending').map((r) => Object.assign({}, r, {
      name: (db.users.find((u) => u.id === r.userId) || {}).name || 'Unknown', dateLabel: formatIsoDate(r.date)
    })),
    pageUrl: pageUrl(req), employees,
    detailTask: openTask(req, db, today),
    showCreateButton: true
  });
});

// Lets the admin see the employee-only game screens (streak broken, task done) with sample data.
router.get('/preview', (req, res) => {
  const show = req.query.show;
  const day = T.isoFromDate(new Date(Date.now() - 86400000));
  const wish = (fromId, name, text) => ({ fromId, name, initials: T.initials(name), photo: '', text, loved: false });
  const birthday = { id: req.session.userId, name: req.session.name, first: firstName(req.session.name), initials: T.initials(req.session.name), photo: '', team: 8,
    wishes: [wish(-1, 'First teammate', 'Happy birthday! Have a great year ahead 🎉'), wish(-2, 'Second teammate', 'Janamdin mubarak! 🎂'), wish(-3, 'Third teammate', 'Party kab hai? 😄')] };
  res.render('admin-preview', {
    crumb: 'Animation Preview', heading: 'Animation Preview', preview: true,
    showBirthday: show === 'birthday', birthdays: show === 'birthday' ? [birthday] : [],
    streakBroken: show === 'broken' || show === 'rejected'
      ? { date: day, label: formatIsoDate(day), lost: 5, rejected: show === 'rejected' } : null,
    streakSaved: show === 'saved' ? { label: formatIsoDate(day), streak: 5 } : null
  });
});

// Approve: the leave day doesn't break the employee's streak. Reject: it does.
router.post('/streak-requests/:id/:action(approve|reject)', (req, res) => {
  const db = load();
  const r = (db.streakRequests || []).find((x) => x.id === Number(req.params.id) && x.status === 'pending');
  if (r) {
    r.status = req.params.action === 'approve' ? 'approved' : 'rejected';
    r.decidedAt = new Date().toISOString();
    const who = (db.users.find((u) => u.id === r.userId) || {}).name || 'someone';
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> ${r.status} ${T.escapeHtml(who)}'s streak leave for ${formatIsoDate(r.date)}`);
    save(db);
  }
  res.redirect('/admin/day');
});

router.get('/reports', (req, res) => {
  const { today, employees, decorated } = loadCommon();
  const filters = T.dayRange(req.query);
  res.render('admin-reports', {
    crumb: 'Reports', heading: 'Reports',
    filters, reports: T.reportsData(T.filterTasks(decorated, filters, today), employees), pageUrl: pageUrl(req), employees,
    showCreateButton: true
  });
});

// ---- Task create / edit / delete ----

router.post('/tasks', (req, res) => {
  const db = load();
  const built = T.buildTaskFromForm(req.body, { id: req.session.userId, name: req.session.name }, todayStr());
  if (!built) return res.redirect('/admin/tasks');

  const newTask = Object.assign({ id: db.nextId.tasks++ }, built);
  db.tasks.push(newTask);

  const assignee = db.users.find((u) => u.id === newTask.assignedTo);
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> created task "${T.escapeHtml(newTask.title)}" and assigned it to ${T.escapeHtml(assignee ? assignee.name : 'someone')}`);
  save(db);
  res.redirect('/admin/tasks?task=' + newTask.id);
});

router.post('/tasks/:id/update', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  if (!task) return res.redirect(req.body.back || '/admin/tasks');
  const body = req.body;
  const today = todayStr();

  if (body.title !== undefined && body.title.trim()) task.title = body.title.trim();
  if (body.description !== undefined) task.description = body.description.trim();
  if (body.priority !== undefined && ['high', 'medium', 'low'].includes(body.priority)) task.priority = body.priority;
  if (body.startDate) task.startDate = body.startDate;
  if (body.dueDate) task.dueDate = body.dueDate;
  // Every-15-days no longer takes a typed due date — moving the Start Date
  // re-derives it from the interval instead (unless a due date was submitted alongside it).
  if (task.recurrence === 'biweekly' && body.startDate && !body.dueDate) {
    task.dueDate = T.computeNextDueDate(task.startDate, task.recurrence);
  }
  if (body.recurrence !== undefined && (body.recurrence === 'none' || T.RECUR_DAYS[body.recurrence])) {
    task.recurrence = body.recurrence;
    // Switching a task to Weekly needs a day range right away so it has a real
    // start/due date — default it to today's weekday until the admin picks otherwise.
    if (body.recurrence === 'weekly' && (task.weeklyFromDay == null || task.weeklyToDay == null)) {
      const dow = new Date(today + 'T00:00:00').getDay();
      task.weeklyFromDay = dow;
      task.weeklyToDay = dow;
      const range = T.computeWeeklyRange(dow, dow, today);
      task.startDate = range.startDate;
      task.dueDate = range.dueDate;
    } else if (body.recurrence === 'monthly' && task.monthlyDay == null) {
      const day = new Date(today + 'T00:00:00').getDate();
      task.monthlyDay = day;
      task.startDate = T.computeMonthlyOccurrence(day, today);
      task.dueDate = task.startDate;
    } else if (body.recurrence === 'biweekly') {
      task.dueDate = T.computeNextDueDate(task.startDate || today, body.recurrence);
    }
  }

  if (task.recurrence === 'monthly' && body.monthlyDay !== undefined) {
    const day = Number(body.monthlyDay);
    if (Number.isInteger(day) && day >= 1 && day <= 31) {
      task.monthlyDay = day;
      task.startDate = T.computeMonthlyOccurrence(day, today);
      task.dueDate = task.startDate;
    }
  }

  if (task.recurrence === 'weekly' && (body.weeklyFromDay !== undefined || body.weeklyToDay !== undefined)) {
    const fromDay = body.weeklyFromDay !== undefined ? Number(body.weeklyFromDay) : task.weeklyFromDay;
    let toDay = body.weeklyToDay !== undefined ? Number(body.weeklyToDay) : task.weeklyToDay;
    if (toDay < fromDay) toDay = fromDay;
    task.weeklyFromDay = fromDay;
    task.weeklyToDay = toDay;
    const range = T.computeWeeklyRange(fromDay, toDay, today);
    task.startDate = range.startDate;
    task.dueDate = range.dueDate;
  }

  if (body.assignedTo !== undefined && Number(body.assignedTo) !== task.assignedTo) {
    task.assignedTo = Number(body.assignedTo);
    const assignee = db.users.find((u) => u.id === task.assignedTo);
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> reassigned "${T.escapeHtml(task.title)}" to ${T.escapeHtml(assignee ? assignee.name : 'someone')}`);
  }

  // An admin changing an employee's own task takes it over: the employee can no longer
  // edit or delete it (see T.ownEditable) and sees a "Changed by admin" badge.
  if (task.isAdditional && task.assignedById !== req.session.userId) task.adminEdited = true;
  // Puts the task on the assignee's bell until they open it (cleared in server.js).
  if (task.assignedTo !== req.session.userId) task.adminChangeUnseen = true;

  save(db);
  res.redirect(T.reopenUrl(body.back, task.id));
});

router.post('/tasks/:id/toggle-milestone', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  if (task) {
    task.isMilestone = !task.isMilestone;
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> ${task.isMilestone ? 'marked' : 'unmarked'} "${T.escapeHtml(task.title)}" as a milestone`);
    save(db);
  }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/delete', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  if (task) {
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> deleted "${T.escapeHtml(task.title)}"`);
    db.tasks = db.tasks.filter((t) => t.id !== task.id);
    save(db);
  }
  res.redirect(req.body.back || '/admin/tasks');
});

// ---- Checklist / files / comments ----

router.post('/tasks/:id/checklist/add', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  const text = (req.body.text || '').trim();
  if (task && text) { task.checklist.push({ text, done: false }); save(db); }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/checklist/:idx/toggle', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  const item = task && task.checklist[Number(req.params.idx)];
  if (item) { item.done = !item.done; save(db); }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/checklist/:idx/remove', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  if (task) { task.checklist.splice(Number(req.params.idx), 1); save(db); }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/files/add', (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) return res.redirect(T.reopenUrl(req.body.back, req.params.id));
    const db = load();
    const task = db.tasks.find((t) => t.id === Number(req.params.id));
    if (task && req.file) {
      task.files.push({ name: req.file.originalname, url: '/uploads/' + req.file.filename });
      save(db);
    }
    res.redirect(T.reopenUrl(req.body.back, req.params.id));
  });
});

router.post('/tasks/:id/files/:idx/remove', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  const file = task && task.files[Number(req.params.idx)];
  if (file) {
    task.files.splice(Number(req.params.idx), 1);
    save(db);
    if (file.url && file.url.startsWith('/uploads/')) {
      const filePath = path.join(__dirname, '..', 'uploads', path.basename(file.url));
      fs.unlink(filePath, () => {});
    }
  }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/comment', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  const text = (req.body.text || '').trim();
  if (task && text) {
    T.addComment(db, task, req.session, text, false);
    save(db);
  }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

// ---- Review & approval ----

router.post('/tasks/:id/approve', (req, res) => {
  const db = load();
  const today = todayStr();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  if (!task) return res.redirect(req.body.back || '/admin/review');

  task.status = 'completed';
  task.completedAt = new Date().toISOString();
  const spawned = T.spawnRecurrence(db, task, today);
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> approved "${T.escapeHtml(task.title)}"` + (spawned ? ' — next occurrence created' : ''));
  save(db);
  res.redirect(T.reopenUrl(req.body.back, task.id));
});

router.post('/tasks/:id/request-changes', (req, res) => {
  const db = load();
  const task = db.tasks.find((t) => t.id === Number(req.params.id));
  if (!task) return res.redirect(req.body.back || '/admin/review');

  const feedback = (req.body.feedback || '').trim();
  if (!feedback) return res.redirect(T.reopenUrl(req.body.back, task.id));

  task.status = 'changes';
  T.addComment(db, task, req.session, feedback, true);
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> requested changes on "${T.escapeHtml(task.title)}"`);
  save(db);
  res.redirect(T.reopenUrl(req.body.back, task.id));
});

// ---- Settings: Employee Management + Departments & Roles ----

function settingsRedirect(tab, error) {
  const params = new URLSearchParams();
  if (tab && tab !== 'employees') params.set('tab', tab);
  if (error) params.set('error', error);
  const qs = params.toString();
  return '/admin/settings' + (qs ? '?' + qs : '');
}

// One image in a form field; fail(req, res, message) answers a bad file. The form is multipart, so multer also fills req.body.
function imageUpload(field, fail) {
  return (req, res, next) => upload.single(field)(req, res, (err) => {
    if (err) return fail(req, res, 'Image upload failed: ' + err.message);
    if (req.file && !/^image\/(png|jpeg|webp|gif)$/.test(req.file.mimetype)) {
      fs.unlink(req.file.path, () => {});
      return fail(req, res, 'Image must be a PNG, JPG, WEBP or GIF.');
    }
    // A form refused after the upload (email in use, no department...) must not leave its file behind.
    res.on('finish', () => { if (req.file && !req.file.kept) fs.unlink(req.file.path, () => {}); });
    next();
  });
}

function deleteImage(url) {
  if (url) fs.unlink(path.join(__dirname, '..', 'uploads', path.basename(url)), () => {});
}

// Points obj[key] at the newly uploaded image and deletes the one it replaces.
function setImage(obj, key, file) {
  if (!file) return;
  file.kept = true;
  deleteImage(obj[key]);
  obj[key] = '/uploads/' + file.filename;
}

// Employee photo, shown on the TV board.
const photoUpload = imageUpload('photo', (req, res, message) => res.redirect(settingsRedirect('employees', message)));

// ---- Announcements: a banner on the employee and admin dashboards between two times ----

// `form` refills the fields after a mistake, so nothing typed is lost.
function renderAnnouncements(req, res, error, form) {
  const db = load();
  const editing = db.announcements.find((a) => a.id === Number(req.params.id || req.query.edit));
  const now = nowInput();
  const weekLater = new Date();
  weekLater.setDate(weekLater.getDate() + 7);
  res.status(error ? 400 : 200).render('admin-announcements', {
    crumb: 'Announcements', heading: 'Announcements',
    announcements: listAnnouncements(db), error: error || null,
    editId: editing ? editing.id : null,
    form: Object.assign({ title: '', text: '', image: '', startAt: now, endAt: nowInput(weekLater) }, editing, form)
  });
}

const bannerUpload = imageUpload('image', (req, res, message) => renderAnnouncements(req, res, message, announcementForm(req)));

function announcementForm(req) {
  const val = (k) => String(req.body[k] || '').trim();
  return { title: val('title').slice(0, 120), text: val('text').slice(0, 1000), startAt: val('startAt'), endAt: val('endAt') };
}

router.get('/announcements', (req, res) => renderAnnouncements(req, res));

router.post(['/announcements', '/announcements/:id/edit'], bannerUpload, (req, res) => {
  const form = announcementForm(req);
  if (!form.title) return renderAnnouncements(req, res, 'Please write a title.', form);
  if (!isTime(form.startAt) || !isTime(form.endAt)) return renderAnnouncements(req, res, 'Please choose the start and end time.', form);
  if (form.endAt <= form.startAt) return renderAnnouncements(req, res, 'End time must be after the start time.', form);

  const db = load();
  let a = db.announcements.find((x) => x.id === Number(req.params.id));
  if (req.params.id && !a) return res.redirect('/admin/announcements'); // deleted meanwhile
  if (!a) {
    a = { id: db.nextId.announcements++, image: '', createdBy: req.session.name, createdAt: new Date().toISOString() };
    db.announcements.push(a);
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> added the announcement "${T.escapeHtml(form.title)}"`);
  }
  Object.assign(a, form);
  setImage(a, 'image', req.file);
  save(db);
  res.redirect('/admin/announcements');
});

router.post('/announcements/:id/delete', (req, res) => {
  const db = load();
  const a = db.announcements.find((x) => x.id === Number(req.params.id));
  if (a) {
    db.announcements.splice(db.announcements.indexOf(a), 1);
    save(db);
    deleteImage(a.image);
  }
  res.redirect('/admin/announcements');
});

router.get('/settings', (req, res) => {
  const db = load();
  const tab = req.query.tab === 'departments' ? 'departments' : 'employees';
  // Deactivated accounts stay listed so they can be switched back on; removed ones do not.
  const users = db.users.filter((u) => u.active || u.deactivated);
  const departments = db.departments || [];

  res.render('admin-settings', {
    crumb: 'Settings', heading: 'Settings',
    tab, users, departments,
    userCount: users.length,
    deptCount: departments.length,
    badgeColors: BADGE_COLORS,
    error: req.query.error || null
  });
});

router.post('/settings/employees', photoUpload, (req, res) => {
  const { name, email, password, role, departmentId, roleTitle, color } = req.body;
  const db = load();
  const finalRole = role === 'admin' || role === 'viewer' ? role : 'employee';

  if (!name || !email || !password) {
    return res.redirect(settingsRedirect('employees', 'Full name, email, and password are required.'));
  }
  if (db.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
    return res.redirect(settingsRedirect('employees', 'Email already in use.'));
  }

  let department, finalRoleTitle, finalColor;
  if (finalRole === 'employee') {
    const dept = (db.departments || []).find((d) => d.id === departmentId);
    if (!dept) return res.redirect(settingsRedirect('employees', 'Please select a department.'));
    if (!roleTitle) return res.redirect(settingsRedirect('employees', 'Please select a role.'));
    department = dept.name;
    finalRoleTitle = roleTitle;
    finalColor = color || BADGE_COLORS[0];
  }

  db.users.push({
    id: db.nextId.users++,
    name, email,
    passwordHash: bcrypt.hashSync(password, 10),
    role: finalRole,
    department, roleTitle: finalRoleTitle, color: finalColor,
    // A department head is an employee who can also create tasks for their own department.
    isDeptHead: finalRole === 'employee' && !!req.body.isDeptHead,
    active: true
  });
  setImage(db.users[db.users.length - 1], 'photo', req.file);
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> added ${T.escapeHtml(name)} to the team`);
  save(db);
  res.redirect('/admin/settings');
});

router.post('/settings/employees/:id/edit', photoUpload, (req, res) => {
  const { name, email, password, role, departmentId, roleTitle, color } = req.body;
  const db = load();
  const targetId = Number(req.params.id);
  const user = db.users.find((u) => u.id === targetId);

  if (!user) return res.redirect(settingsRedirect('employees', 'User not found.'));
  if (!name || !email) {
    return res.redirect(settingsRedirect('employees', 'Full name and email are required.'));
  }

  const finalRole = role === 'admin' || role === 'viewer' ? role : 'employee';
  if (db.users.some((u) => u.id !== targetId && u.email.toLowerCase() === email.toLowerCase())) {
    return res.redirect(settingsRedirect('employees', 'Email already in use.'));
  }
  if (user.role === 'admin' && finalRole !== 'admin') {
    const activeAdmins = db.users.filter((u) => u.role === 'admin' && u.active);
    if (activeAdmins.length <= 1) return res.redirect(settingsRedirect('employees', 'At least one admin must remain.'));
  }

  user.name = name;
  user.email = email;
  user.role = finalRole;
  if (finalRole === 'employee') {
    const dept = (db.departments || []).find((d) => d.id === departmentId);
    if (!dept) return res.redirect(settingsRedirect('employees', 'Please select a department.'));
    if (!roleTitle) return res.redirect(settingsRedirect('employees', 'Please select a role.'));
    user.department = dept.name;
    user.roleTitle = roleTitle;
    user.color = color || user.color || BADGE_COLORS[0];
    user.isDeptHead = !!req.body.isDeptHead;
  } else {
    user.department = undefined;
    user.roleTitle = undefined;
    user.color = undefined;
    user.isDeptHead = false;
  }
  if (password) user.passwordHash = bcrypt.hashSync(password, 10);
  setImage(user, 'photo', req.file);

  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> updated ${T.escapeHtml(name)}'s profile`);
  save(db);
  res.redirect('/admin/settings');
});

// The Settings page sends back a small copy of a photo saved before photos were shrunk on upload
// (see partials/employee-modal.ejs). The big original stays in uploads/.
router.post('/settings/employees/:id/photo', photoUpload, (req, res) => {
  const db = load();
  const user = db.users.find((u) => u.id === Number(req.params.id));
  // Skipped if the photo was changed meanwhile.
  if (user && req.file && user.photo && user.photo === req.body.old) {
    req.file.kept = true;
    user.photo = '/uploads/' + req.file.filename;
    save(db);
  }
  res.sendStatus(204);
});

router.post('/settings/employees/:id/delete', (req, res) => {
  const db = load();
  const targetId = Number(req.params.id);
  const user = db.users.find((u) => u.id === targetId);

  if (!user) return res.redirect('/admin/settings');
  if (targetId === req.session.userId) {
    return res.redirect(settingsRedirect('employees', 'You cannot remove your own account.'));
  }
  if (user.role === 'admin') {
    const activeAdmins = db.users.filter((u) => u.role === 'admin' && u.active);
    if (activeAdmins.length <= 1) return res.redirect(settingsRedirect('employees', 'At least one admin must remain.'));
  }
  const assignedCount = db.tasks.filter((t) => t.assignedTo === targetId).length;
  if (assignedCount > 0) {
    return res.redirect(settingsRedirect('employees', `Can't remove ${user.name} — they have ${assignedCount} task(s) assigned. Reassign those first.`));
  }

  user.active = false;
  user.deactivated = false;
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> removed ${T.escapeHtml(user.name)} from the team`);
  save(db);
  res.redirect('/admin/settings');
});

// Deactivate = cannot log in or be given new tasks, but keeps their tasks and can be switched back on.
router.post('/settings/employees/:id/toggle-active', (req, res) => {
  const db = load();
  const targetId = Number(req.params.id);
  const user = db.users.find((u) => u.id === targetId && (u.active || u.deactivated));

  if (!user) return res.redirect('/admin/settings');
  if (targetId === req.session.userId) {
    return res.redirect(settingsRedirect('employees', 'You cannot deactivate your own account.'));
  }
  if (user.active && user.role === 'admin') {
    const activeAdmins = db.users.filter((u) => u.role === 'admin' && u.active);
    if (activeAdmins.length <= 1) return res.redirect(settingsRedirect('employees', 'At least one admin must remain.'));
  }

  user.deactivated = user.active;
  user.active = !user.active;
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> ${user.active ? 'activated' : 'deactivated'} ${T.escapeHtml(user.name)}`);
  save(db);
  res.redirect('/admin/settings');
});

router.post('/settings/departments', (req, res) => {
  const name = (req.body.name || '').trim();
  const db = load();
  db.departments = db.departments || [];

  if (!name) return res.redirect(settingsRedirect('departments', 'Department name is required.'));
  if (db.departments.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    return res.redirect(settingsRedirect('departments', 'That department already exists.'));
  }

  db.departments.push({ id: uniqueSlug(name, db.departments), name, roles: [] });
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> added department ${T.escapeHtml(name)}`);
  save(db);
  res.redirect(settingsRedirect('departments'));
});

router.post('/settings/departments/:id/delete', (req, res) => {
  const db = load();
  db.departments = db.departments || [];
  const dept = db.departments.find((d) => d.id === req.params.id);
  if (!dept) return res.redirect(settingsRedirect('departments'));

  const assignedCount = db.users.filter((u) => u.role === 'employee' && u.active && u.department === dept.name).length;
  if (assignedCount > 0) {
    return res.redirect(settingsRedirect('departments', `Can't remove ${dept.name} — ${assignedCount} employee(s) are in this department.`));
  }
  if (db.departments.length <= 1) {
    return res.redirect(settingsRedirect('departments', 'At least one department must remain.'));
  }

  db.departments = db.departments.filter((d) => d.id !== dept.id);
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> removed department ${T.escapeHtml(dept.name)}`);
  save(db);
  res.redirect(settingsRedirect('departments'));
});

router.post('/settings/departments/:id/roles/add', (req, res) => {
  const db = load();
  db.departments = db.departments || [];
  const dept = db.departments.find((d) => d.id === req.params.id);
  const value = (req.body.role || '').trim();
  if (!dept || !value) return res.redirect(settingsRedirect('departments'));

  if (dept.roles.some((r) => r.toLowerCase() === value.toLowerCase())) {
    return res.redirect(settingsRedirect('departments', `"${value}" already exists in ${dept.name}.`));
  }
  dept.roles.push(value);
  save(db);
  res.redirect(settingsRedirect('departments'));
});

router.post('/settings/departments/:id/roles/:idx/remove', (req, res) => {
  const db = load();
  db.departments = db.departments || [];
  const dept = db.departments.find((d) => d.id === req.params.id);
  if (!dept) return res.redirect(settingsRedirect('departments'));

  const roleName = dept.roles[Number(req.params.idx)];
  const inUse = db.users.some((u) => u.role === 'employee' && u.active && u.department === dept.name && u.roleTitle === roleName);
  if (inUse) {
    return res.redirect(settingsRedirect('departments', `Can't remove "${roleName}" — an employee has this role.`));
  }
  dept.roles.splice(Number(req.params.idx), 1);
  save(db);
  res.redirect(settingsRedirect('departments'));
});

module.exports = router;
