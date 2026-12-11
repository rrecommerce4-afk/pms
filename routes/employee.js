const express = require('express');
const { load, save, todayStr, logActivity } = require('../db');
const { requireEmployee, requireEmployeeOrAdmin } = require('../middleware/auth');
const { greetingWord, firstName, addDays, formatIsoDate } = require('../utils');
const T = require('../lib/tasks');
const { registerTodoRoutes } = require('../lib/todos');
const { liveAnnouncements } = require('../lib/announcements');

const router = express.Router();
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
// Pages are employee-only; the POST task actions also accept admins (for their own assigned tasks —
// myTask() still only lets a user act on tasks assigned to them).
router.use((req, res, next) => (req.method === 'GET' ? requireEmployee : requireEmployeeOrAdmin)(req, res, next));

function pageUrl(req) {
  const params = new URLSearchParams();
  ['q', 'due', 'date', 'from', 'to', 'employee', 'view'].forEach((k) => { if (req.query[k]) params.set(k, req.query[k]); });
  const qs = params.toString();
  return req.baseUrl + req.path + (qs ? '?' + qs : '');
}

function calendarPageUrl(req) {
  const params = new URLSearchParams();
  if (req.query.month) params.set('month', req.query.month);
  const qs = params.toString();
  return req.baseUrl + req.path + (qs ? '?' + qs : '');
}

function loadCommon(req) {
  const db = load();
  const today = todayStr();
  const mine = db.tasks.filter((t) => t.assignedTo === req.session.userId);
  const decorated = T.decorateAll(mine, db.users, today);
  return { db, today, decorated };
}

function openTask(req, db, today) {
  const id = req.query.task ? Number(req.query.task) : null;
  if (!id) return null;
  const t = db.tasks.find((x) => x.id === id && x.assignedTo === req.session.userId);
  return t ? T.decorate(t, db.users, today) : null;
}

function myTask(db, id, userId) {
  const t = db.tasks.find((x) => x.id === Number(id));
  return t && t.assignedTo === userId ? t : null;
}

// The logged-in user if they're a department head (an employee flagged isDeptHead), else null.
function currentHead(db, req) {
  const me = db.users.find((u) => u.id === req.session.userId);
  return me && me.active && me.role === 'employee' && me.isDeptHead && me.department ? me : null;
}

router.use((req, res, next) => {
  const db = load();
  const mine = db.tasks.filter((t) => t.assignedTo === req.session.userId);
  res.locals.navCounts = { myTasks: mine.length };
  const head = currentHead(db, req);
  res.locals.isDeptHead = !!head;
  if (head) {
    res.locals.headDepartment = head.department;
    res.locals.roleLabel = 'Department Head';
  }
  next();
});

router.get('/dashboard', (req, res) => {
  const { db, today, decorated } = loadCommon(req);
  const q = (req.query.q || '').trim();
  const filters = Object.assign({ q, view: req.query.view === 'kanban' ? 'kanban' : 'list' }, T.dayRange(req.query));
  const taskListTasks = T.filterTasks(decorated, filters, today);
  const uid = req.session.userId;
  const offDays = T.streakOffDays(db, uid);
  const brk = T.streakBreak(decorated, today, offDays);
  const myRequests = (db.streakRequests || []).filter((r) => r.userId === uid);
  // Leave the admin has accepted since the last visit: celebrate it once, then remember it was shown.
  const justApproved = myRequests.filter((r) => r.status === 'approved' && !r.seen);
  if (justApproved.length) { justApproved.forEach((r) => { r.seen = true; }); save(db); }

  res.render('employee-dashboard', {
    crumb: 'Dashboard',
    heading: `${greetingWord()}, ${firstName(req.session.name)}`,
    filters, pageUrl: pageUrl(req),
    announcements: liveAnnouncements(db),
    summary: T.employeeSummaryCards(decorated),
    milestones: T.milestoneTasks(decorated),
    focus: T.todaysFocus(decorated, today),
    tomorrowTasks: T.tomorrowsTasks(decorated, today),
    doneToday: T.doneToday(decorated, today).length,
    stats: T.streakStats(decorated, today, offDays),
    // Full-screen "streak broken" moment, shown once per break (until dismissed or leave is asked for).
    streakBroken: brk && (db.streakSeen || {})[uid] !== brk.date
      ? Object.assign({ label: formatIsoDate(brk.date), rejected: myRequests.some((r) => r.date === brk.date && r.status === 'rejected') }, brk)
      : null,
    streakSaved: justApproved.length
      ? { label: justApproved.map((r) => formatIsoDate(r.date)).join(', '), streak: T.streakStats(decorated, today, offDays).streak }
      : null,
    leaveDay: T.leaveDay(decorated, today, offDays, myRequests.filter((r) => r.status === 'rejected').map((r) => r.date)),
    leavePending: myRequests.filter((r) => r.status === 'pending').length,
    me: { photo: (db.users.find((u) => u.id === uid) || {}).photo || '', initials: T.initials(req.session.name) },
    month: T.monthStats(decorated, today, db.holidays),
    todayIso: today,
    showAddTaskButton: true,
    groups: T.groupByRecurrence(taskListTasks),
    taskListTasks,
    reviewUpdates: decorated.filter((t) => t.status === 'changes' || t.status === 'completed').slice(0, 4),
    upcoming: decorated.filter((t) => t.status === 'todo').slice(0, 4),
    detailTask: openTask(req, db, today),
    showSearch: true, searchPlaceholder: 'Search my tasks...'
  });
});

router.get('/tasks', (req, res) => {
  const { db, today, decorated } = loadCommon(req);
  const filters = Object.assign({ q: (req.query.q || '').trim(), view: req.query.view === 'kanban' ? 'kanban' : 'list' }, T.dayRange(req.query));
  const filtered = T.taskCards(decorated, filters, today, db.holidays);

  res.render('employee-tasks', {
    crumb: 'My Tasks', heading: 'My Tasks',
    filters, pageUrl: pageUrl(req), filtered, todayIso: today,
    groups: T.groupByRecurrence(filtered),
    detailTask: openTask(req, db, today),
    showSearch: true, searchPlaceholder: 'Search my tasks...',
    showAddTaskButton: true
  });
});

router.get('/submitted', (req, res) => {
  const { db, today, decorated } = loadCommon(req);
  const filters = T.dayRange(req.query);
  res.render('employee-submitted', {
    crumb: 'Submitted for Review', heading: 'Submitted for Review',
    filters, filtered: T.filterTasks(decorated, filters, today).filter((t) => t.status === 'review'),
    pageUrl: pageUrl(req), detailTask: openTask(req, db, today)
  });
});

router.get('/completed', (req, res) => {
  const { db, today, decorated } = loadCommon(req);
  const filters = T.dayRange(req.query);
  res.render('employee-completed', {
    crumb: 'Completed Tasks', heading: 'Completed Tasks',
    filters, filtered: T.taskCards(decorated, filters, today, db.holidays).filter((t) => t.status === 'completed'),
    pageUrl: pageUrl(req), detailTask: openTask(req, db, today)
  });
});

router.get('/calendar', (req, res) => {
  const { db, today, decorated } = loadCommon(req);
  res.render('employee-calendar', {
    crumb: 'My Calendar', heading: 'My Calendar',
    calendar: T.buildMonthCalendar(decorated, req.query.month, today),
    todayIsoMonth: today.slice(0, 7),
    pageUrl: calendarPageUrl(req),
    detailTask: openTask(req, db, today)
  });
});

registerTodoRoutes(router);

// ---- Department head: view + create tasks for their own department only ----

router.get('/department', (req, res) => {
  const db = load();
  const head = currentHead(db, req);
  if (!head) return res.status(403).send('Forbidden: department heads only');
  const today = todayStr();
  const members = T.departmentMembers(db.users, head);
  const memberIds = members.map((m) => m.id);
  const deptTasks = T.decorateAll(db.tasks.filter((t) => memberIds.includes(t.assignedTo)), db.users, today);
  const filters = Object.assign({
    q: (req.query.q || '').trim(),
    due: req.query.due || 'all',
    employee: req.query.employee || 'all',
    view: req.query.view === 'kanban' ? 'kanban' : 'list'
  }, T.dayRange(req.query));
  const taskId = req.query.task ? Number(req.query.task) : null;
  const detail = taskId && db.tasks.find((t) => t.id === taskId && memberIds.includes(t.assignedTo));

  res.render('employee-department', {
    crumb: 'My Department', heading: head.department,
    filters, pageUrl: pageUrl(req),
    filtered: T.filterTasks(deptTasks, filters, today),
    employees: members, assignees: members,
    taskFormAction: '/employee/department/tasks',
    detailTask: detail ? T.decorate(detail, db.users, today) : null,
    showSearch: true, showFilters: true, showCreateButton: true, searchPlaceholder: 'Search department tasks...'
  });
});

router.post('/department/tasks', (req, res) => {
  const db = load();
  const head = currentHead(db, req);
  if (!head) return res.status(403).send('Forbidden: department heads only');

  // Enforced here, not just in the dropdown: a head can only assign within their own department.
  const assignee = T.departmentMembers(db.users, head).find((u) => u.id === Number(req.body.assignedTo));
  if (!assignee) return res.redirect('/employee/department');

  const built = T.buildTaskFromForm(req.body, { id: head.id, name: head.name }, todayStr());
  if (!built) return res.redirect('/employee/department');
  built.isMilestone = false;

  const newTask = Object.assign({ id: db.nextId.tasks++ }, built);
  db.tasks.push(newTask);
  logActivity(db, `<b>${T.escapeHtml(head.name)}</b> (${T.escapeHtml(head.department)} head) created task "${T.escapeHtml(newTask.title)}" and assigned it to ${T.escapeHtml(assignee.name)}`);
  save(db);
  res.redirect('/employee/department?task=' + newTask.id);
});

// ---- Own task: an employee (or admin, for their own list) adding their own task —
// one-time, daily, weekly or monthly, for today, tomorrow or any date. Always assigned to
// themselves and no review needed — see isReviewFreeRecurring(), which treats isAdditional
// the same as Daily. The admin can still change it afterwards (which locks it, see ownEditable). ----


router.post('/tasks', (req, res) => {
  const db = load();
  const today = todayStr();
  const back = req.body.back || '/employee/tasks';
  // The form has one date: the day a One-time task is for, or the day a Daily one starts.
  // Weekly/Monthly ignore it — buildTaskFromForm works their dates out from the chosen day.
  const date = ISO_DATE.test(req.body.dueDate || '') ? req.body.dueDate : today;
  // A One-time task may run over several days: "Till" is its last day (later than the start).
  const till = req.body.recurrence !== 'daily' && ISO_DATE.test(req.body.tillDate || '') && req.body.tillDate > date ? req.body.tillDate : date;
  const built = T.buildTaskFromForm(
    Object.assign({}, req.body, { assignedTo: req.session.userId, startDate: date, dueDate: till, isMilestone: '' }),
    { id: req.session.userId, name: req.session.name }, today);
  if (!built) return res.redirect(back);

  const newTask = Object.assign({ id: db.nextId.tasks++, isAdditional: true }, built);
  db.tasks.push(newTask);
  logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> added their own ${T.recurLabel(newTask.recurrence) || 'one-time'} task "${T.escapeHtml(newTask.title)}"`);
  save(db);
  res.redirect(back);
});

router.post('/tasks/:id/update', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  if (task && T.ownEditable(task, req.session.userId)) {
    const title = typeof req.body.title === 'string' ? req.body.title.trim() : '';
    if (title) task.title = title;
    if (typeof req.body.description === 'string') task.description = req.body.description.trim();
    save(db);
  }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/delete', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  if (task && T.ownEditable(task, req.session.userId)) {
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> deleted their own task "${T.escapeHtml(task.title)}"`);
    db.tasks = db.tasks.filter((t) => t.id !== task.id);
    save(db);
  }
  res.redirect(req.body.back || '/employee/tasks');
});

// ---- Streak: ask the admin to keep it through a leave day, and dismiss the "broken" screen ----

router.post('/streak/leave', (req, res) => {
  const db = load();
  const today = todayStr();
  const uid = req.session.userId;
  const date = req.body.date;
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
  db.streakRequests = db.streakRequests || [];
  // One request per day, and only for a day near today (no rewriting old history).
  const ok = ISO_DATE.test(date || '') && reason && date >= addDays(today, -14) && date <= addDays(today, 30) &&
    !db.streakRequests.some((r) => r.userId === uid && r.date === date);
  if (ok) {
    db.nextId.streakRequests = (db.nextId.streakRequests || 0) + 1;
    db.streakRequests.push({ id: db.nextId.streakRequests, userId: uid, date, reason, status: 'pending', createdAt: new Date().toISOString() });
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> asked to keep their streak for leave on ${formatIsoDate(date)}`);
    save(db);
  }
  res.redirect('/employee/dashboard');
});

router.post('/streak/seen', (req, res) => {
  const db = load();
  if (ISO_DATE.test(req.body.date || '')) {
    db.streakSeen = db.streakSeen || {};
    db.streakSeen[req.session.userId] = req.body.date;
    save(db);
  }
  res.redirect('/employee/dashboard');
});

// ---- Task status actions ----

router.post('/tasks/:id/start', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  if (task && task.status === 'todo') {
    task.status = 'progress';
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> started "${T.escapeHtml(task.title)}"`);
    save(db);
  }
  // stay: the Start button on a card returns to the list instead of opening the task panel.
  res.redirect(req.body.stay ? (req.body.back || '/employee/dashboard') : T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/submit-review', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  if (task && (task.status === 'progress' || task.status === 'changes')) {
    task.status = 'review';
    task.submittedAt = new Date().toISOString();
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> submitted "${T.escapeHtml(task.title)}" for review`);
    save(db);
  }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

// Finishes a review-free task (Daily, or the employee's own) without an admin approval.
function completeNow(db, task, today) {
  // Stays marked Completed for the rest of today so it's clear it's done; the daily
  // catch-up in db.js load() resets it to To Do once the date actually rolls over.
  task.status = 'completed';
  task.completedAt = new Date().toISOString();
  if (task.recurrence === 'daily') {
    // Remember which day this occurrence was done, so the calendar marks only that
    // day Completed — the task itself resets to To Do tomorrow.
    task.completedDates = task.completedDates || [];
    if (task.completedDates.indexOf(today) === -1) task.completedDates.push(today);
  } else {
    // An employee's own Weekly/Monthly task has no admin approval to roll it over,
    // so finishing it lines up the next occurrence right away (no-op for One-time).
    T.spawnRecurrence(db, task, today);
  }
}

// Daily progress on a task: how far along it is (0-100) and a one-line update the admin can read.
// One entry per day (saving again the same day replaces it). 100% finishes the task: complete
// straight away if it needs no review, otherwise it goes to the admin for review.
router.post('/tasks/:id/progress', (req, res) => {
  const db = load();
  const today = todayStr();
  const task = myTask(db, req.params.id, req.session.userId);
  const pct = Math.round(Number(req.body.pct));
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 200) : '';
  let finished = false;
  if (task && pct >= 0 && pct <= 100 && ['todo', 'progress', 'changes'].indexOf(task.status) !== -1) {
    task.progress = pct;
    task.progressLog = (task.progressLog || []).filter((l) => l.date !== today)
      .concat({ date: today, pct, note, at: new Date().toISOString() }).slice(-90);
    if (pct > 0 && task.status === 'todo') task.status = 'progress';
    if (pct === 100) {
      finished = true;
      if (T.isReviewFreeRecurring(task)) completeNow(db, task, today);
      else { task.status = 'review'; task.submittedAt = new Date().toISOString(); }
    }
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> updated "${T.escapeHtml(task.title)}" to ${pct}%${note ? ' — ' + T.escapeHtml(note) : ''}`);
    save(db);
  }
  const to = req.body.back || '/employee/dashboard';
  res.redirect(finished ? to + (to.indexOf('?') !== -1 ? '&' : '?') + 'cheer=1' : to);
});

router.post('/tasks/:id/complete-direct', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  // 'todo' too: the one-click Done button on the dashboard skips the separate Start step.
  // A Daily task that only starts on a later day can't be done early: it would sit Completed
  // through its first real day and then be recorded as missed.
  const notStarted = task && task.recurrence === 'daily' && task.startDate > todayStr();
  let cheer = '';
  // day: the Done button on a missed day's card. It finishes that day (late), never today's.
  if (req.body.day !== undefined) {
    if (task && T.completeMissedDay(task, req.body.day, todayStr())) {
      logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> completed "${T.escapeHtml(task.title)}" late, for ${formatIsoDate(req.body.day)}`);
      save(db);
      cheer = 'cheer=1';
    }
  } else if (task && !notStarted && (task.status === 'todo' || task.status === 'progress') && T.isReviewFreeRecurring(task)) {
    completeNow(db, task, todayStr());
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> completed "${T.escapeHtml(task.title)}" (no review needed)`);
    save(db);
    cheer = 'cheer=1'; // the page it lands on throws confetti (see partials/footer.ejs)
  }
  // stay: the dashboard's Done button returns to the list instead of opening the task panel.
  const to = req.body.stay ? (req.body.back || '/employee/dashboard') : T.reopenUrl(req.body.back, req.params.id);
  res.redirect(cheer ? to + (to.indexOf('?') !== -1 ? '&' : '?') + cheer : to);
});

router.post('/tasks/:id/block', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  const reason = (req.body.reason || '').trim();
  if (task && reason && ['todo', 'progress', 'changes'].indexOf(task.status) !== -1) {
    task.status = 'blocked';
    task.blocked = true;
    task.blockedReason = reason;
    logActivity(db, `<b>${T.escapeHtml(req.session.name)}</b> marked "${T.escapeHtml(task.title)}" as Blocked`);
    save(db);
  }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/unblock', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  if (task && task.status === 'blocked') {
    task.status = 'progress';
    task.blocked = false;
    save(db);
  }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

// ---- Checklist / comments (employee can't remove checklist items — admin only) ----

router.post('/tasks/:id/checklist/add', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  const text = (req.body.text || '').trim();
  if (task && text) { task.checklist.push({ text, done: false }); save(db); }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/checklist/:idx/toggle', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  const item = task && task.checklist[Number(req.params.idx)];
  if (item) { item.done = !item.done; save(db); }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

router.post('/tasks/:id/comment', (req, res) => {
  const db = load();
  const task = myTask(db, req.params.id, req.session.userId);
  const text = (req.body.text || '').trim();
  if (task && text) {
    T.addComment(db, task, req.session, text, false);
    save(db);
  }
  res.redirect(T.reopenUrl(req.body.back, req.params.id));
});

module.exports = router;
