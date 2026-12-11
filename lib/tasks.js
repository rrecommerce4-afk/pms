const { addDays, addMonths, daysBetween, formatIsoDate } = require('../utils');

const STATUSES = ['todo', 'progress', 'review', 'changes', 'blocked', 'completed'];
const STEP_STATUSES = ['todo', 'progress', 'review', 'completed'];

const STATUS_META = {
  todo: { label: 'To Do', pill: 's-todo' },
  progress: { label: 'In Progress', pill: 's-progress' },
  review: { label: 'In Review', pill: 's-review' },
  changes: { label: 'Changes Requested', pill: 's-changes' },
  blocked: { label: 'Blocked', pill: 's-blocked' },
  completed: { label: 'Completed', pill: 's-completed' }
};

const RECUR_META = { none: null, daily: 'Daily', weekly: 'Weekly', biweekly: 'Every 15 days', monthly: 'Monthly' };
const RECUR_DAYS = { daily: 1, weekly: 7, biweekly: 15, monthly: 30 };
const RECUR_GROUPS = [
  { key: 'daily', label: 'Daily' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'biweekly', label: 'Every 15 Days' },
  { key: 'monthly', label: 'Monthly' },
  { key: 'none', label: 'One-time Tasks' }
];

function statusLabel(s) { return (STATUS_META[s] || {}).label || s; }
function statusPillClass(s) { return (STATUS_META[s] || {}).pill || ''; }
function priorityLabel(p) { return p ? p.charAt(0).toUpperCase() + p.slice(1) : ''; }
function recurLabel(r) { return RECUR_META[r] || null; }
// Daily tasks skip review because they reset every day anyway; an Additional Task skips
// review because the employee assigned it to themselves — there's no one else to approve it.
function isReviewFreeRecurring(t) { return t.recurrence === 'daily' || !!t.isAdditional; }
// An employee may edit or delete a task they added themselves — until an admin changes it,
// after which it's the admin's version and only the admin can change it again.
function ownEditable(t, userId) {
  return !!t.isAdditional && t.assignedById === userId && t.assignedTo === userId && !t.adminEdited;
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return parts.map((w) => w[0].toUpperCase()).slice(0, 2).join('') || '??';
}

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function isMultiDay(t) { return t.recurrence !== 'daily' && !!t.startDate && !!t.dueDate && t.startDate < t.dueDate; }

function isOverdue(t, today) {
  return t.status !== 'completed' && !!t.dueDate && t.dueDate < today;
}
function overdueDays(t, today) {
  if (!isOverdue(t, today)) return 0;
  return daysBetween(t.dueDate, today);
}

// How many days after its due date a finished task was done (0 = on time). Work that needed the
// admin's approval counts from the day it was sent for review, so a slow approval isn't "late".
function lateDays(t) {
  const done = t.status === 'completed' && (t.submittedAt || t.completedAt);
  return done && t.dueDate ? Math.max(0, daysBetween(t.dueDate, isoFromDate(new Date(done)))) : 0;
}

function employeeById(users, id) {
  return users.find((u) => u.id === id) || null;
}

// Adds a comment and marks it unread for everyone it concerns: the assignee and all admins, never its author.
function addComment(db, task, author, text, feedback) {
  task.comments.push({ name: author.name, time: new Date().toISOString(), text, feedback });
  task.commentUnseenBy = db.users
    .filter((u) => u.active && u.id !== author.userId && (u.role === 'admin' || u.id === task.assignedTo))
    .map((u) => u.id);
}

function hasNewComment(task, userId) { return (task.commentUnseenBy || []).includes(userId); }

// Opening a task takes it off that user's bell. Returns true when something changed (so the db needs saving).
function markSeen(task, userId) {
  const changed = hasNewComment(task, userId) || !!(task.adminChangeUnseen && task.assignedTo === userId);
  if (!changed) return false;
  task.commentUnseenBy = (task.commentUnseenBy || []).filter((id) => id !== userId);
  if (task.assignedTo === userId) delete task.adminChangeUnseen;
  return true;
}

// Everything on the user's bell, newest comment first, then tasks the admin changed.
function bellAlerts(db, userId, role) {
  const page = role === 'admin' ? '/admin/tasks' : '/employee/tasks';
  const visible = db.tasks.filter((t) => role === 'admin' || t.assignedTo === userId);
  const comments = visible.filter((t) => hasNewComment(t, userId) && t.comments.length).map((t) => {
    const last = t.comments[t.comments.length - 1];
    return {
      icon: last.feedback ? '🔁' : '💬', type: last.feedback ? 'Changes requested' : 'New comment',
      title: t.title, text: `${last.name}: ${last.text}`, time: last.time, timeLabel: formatRelativeTime(last.time),
      href: `${page}?task=${t.id}#taskComments`
    };
  }).sort((a, b) => b.time.localeCompare(a.time));
  const changed = role === 'employee' ? visible.filter((t) => t.adminChangeUnseen).map((t) => ({
    icon: '✏️', type: 'Task changed', title: t.title, text: 'Admin ne task badla', timeLabel: '', href: `${page}?task=${t.id}`
  })) : [];
  return comments.concat(changed);
}

// Attaches derived, render-ready fields (assignee info, status/priority text, overdue state) to a task.
function decorate(task, users, today) {
  const assignee = employeeById(users, task.assignedTo);
  const creator = task.assignedById ? employeeById(users, task.assignedById) : null;
  return Object.assign({}, task, {
    assignedByName: creator ? creator.name : task.assignedByName,
    comments: (task.comments || []).map((c) => Object.assign({}, c, { timeLabel: formatRelativeTime(c.time) })),
    isMilestone: !!task.isMilestone,
    isAdditional: !!task.isAdditional,
    adminEdited: !!task.adminEdited,
    // A task that runs over several days (start before due) gets "Day 2 of 3" and a progress slider.
    multiDay: isMultiDay(task),
    dayTotal: isMultiDay(task) ? daysBetween(task.startDate, task.dueDate) + 1 : 1,
    dayNo: isMultiDay(task) ? Math.min(Math.max(daysBetween(task.startDate, today) + 1, 1), daysBetween(task.startDate, task.dueDate) + 1) : 1,
    progress: task.progress || 0,
    progressLog: task.progressLog || [],
    progressNote: ((task.progressLog || []).slice(-1)[0] || {}).note || '',
    progressToday: ((task.progressLog || []).find((l) => l.date === today) || {}).note || '',
    reviewFree: isReviewFreeRecurring(task),
    assigneeName: assignee ? assignee.name : 'Unassigned',
    assigneeDept: assignee ? (assignee.department || 'Team Member') : '',
    assigneeInitials: assignee ? initials(assignee.name) : '??',
    overdue: isOverdue(task, today),
    overdueDaysCount: overdueDays(task, today),
    lateDays: lateDays(task),
    statusLabel: statusLabel(task.status),
    statusPill: statusPillClass(task.status),
    priorityText: priorityLabel(task.priority),
    recurText: recurLabel(task.recurrence),
    dueLabel: task.dueDate ? formatIsoDate(task.dueDate) : '—',
    startLabel: task.startDate ? formatIsoDate(task.startDate) : '—'
  });
}

function decorateAll(tasks, users, today) {
  return tasks.map((t) => decorate(t, users, today));
}

function matchesSearch(t, term) {
  if (!term) return true;
  const q = term.toLowerCase();
  return t.title.toLowerCase().indexOf(q) !== -1 ||
    String(t.id).indexOf(q) !== -1 ||
    (t.assigneeName || '').toLowerCase().indexOf(q) !== -1;
}

function matchesDueFilter(t, filter, today) {
  if (filter === 'overdue') return t.overdue;
  if (filter === 'today') return t.dueDate === today;
  if (filter === 'week') return !!t.dueDate && t.dueDate >= today && t.dueDate <= addDays(today, 7);
  return true;
}

// A Daily task as it stood on one of its days. It is one row forever, so its past days come
// from completedDates / missedDates / lateDates (a missed day that was done afterwards). dayCard: a card
// for such a past day, so it offers no Delete, which would remove the whole task.
function onDate(t, date, today) {
  const then = { dueDate: date, dueLabel: formatIsoDate(date), dayCard: date !== t.dueDate };
  const lateOn = (t.lateDates || {})[date];
  if (lateOn || (t.completedDates || []).indexOf(date) !== -1) {
    return Object.assign({}, t, then, { status: 'completed', statusLabel: statusLabel('completed'), statusPill: statusPillClass('completed'), completedAt: lateOn || date, overdue: false, overdueDaysCount: 0, lateDays: lateOn ? daysBetween(date, lateOn) : 0 });
  }
  if ((t.missedDates || []).indexOf(date) !== -1) {
    return Object.assign({}, t, then, { status: 'todo', statusLabel: statusLabel('todo'), statusPill: statusPillClass('todo'), overdue: true, overdueDaysCount: daysBetween(date, today), lateDays: 0, missedDay: date });
  }
  return t.dueDate === date ? t : null;
}

// The same for a stretch of days; either end may be left open (''). A Daily task has many days in
// the stretch but is still one row, so it shows as it stood on the latest of them.
function inRange(t, from, to, today) {
  const inside = (d) => !!d && (!from || d >= from) && (!to || d <= to);
  if (t.recurrence === 'daily') {
    const last = (t.completedDates || []).concat(t.missedDates || [], Object.keys(t.lateDates || {}), t.dueDate).filter(inside).sort().pop();
    return last ? onDate(t, last, today) : null;
  }
  const starts = isMultiDay(t) ? t.startDate : t.dueDate;
  const overlaps = !!t.dueDate && (!to || starts <= to) && (!from || t.dueDate >= from);
  return overlaps || (t.status === 'completed' && t.completedAt && inside(isoFromDate(new Date(t.completedAt)))) ? t : null;
}

// The days asked for in the address: ?from= and/or ?to=, or ?date= for a single day.
function dayRange(query) {
  const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
  const from = day(query.date) || day(query.from);
  const to = day(query.date) || day(query.to);
  return from && to && from > to ? { from: to, to: from } : { from, to };
}

// Filters an already-decorated task list by free-text search, a due-date bucket, a stretch of days, and/or assignee.
function filterTasks(decoratedTasks, opts, today) {
  const o = opts || {};
  const list = o.from || o.to ? decoratedTasks.map((t) => inRange(t, o.from, o.to, today)).filter(Boolean) : decoratedTasks;
  return list.filter((t) => {
    if (!matchesSearch(t, o.q)) return false;
    if (o.due && o.due !== 'all' && !matchesDueFilter(t, o.due, today)) return false;
    if (o.employee && o.employee !== 'all' && String(t.assignedTo) !== String(o.employee)) return false;
    return true;
  });
}

// filterTasks() plus one extra card for each missed day of a Daily task, so it can still be done, and
// for each missed day done late. With no days chosen: what was missed on the last working day and
// what was done late today.
function taskCards(decorated, opts, today, holidays) {
  const cards = filterTasks(decorated, opts, today);
  const { from, to } = opts;
  const inside = (d) => (!from || d >= from) && (!to || d <= to);
  const yesterday = addDays(today, -1);
  const lastWorkDay = isSunday(yesterday) ? addDays(today, -2) : yesterday;
  const extra = [];
  filterTasks(decorated, Object.assign({}, opts, { from: '', to: '' }), today).forEach((t) => {
    if (t.recurrence !== 'daily') return;
    const late = t.lateDates || {};
    const missed = (t.missedDates || []).filter((d) => (from || to ? inside(d) : d === lastWorkDay) && !isSunday(d) && (holidays || []).indexOf(d) === -1);
    const done = Object.keys(late).filter((d) => (from || to ? inside(d) || inside(late[d]) : late[d] === today));
    missed.concat(done).forEach((d) => {
      if (!cards.some((c) => c.id === t.id && c.dueDate === d)) extra.push(onDate(t, d, today));
    });
  });
  return cards.concat(extra);
}

// A Daily task's missed day, done afterwards: it stops being missed and counts as done late.
function completeMissedDay(task, day, today) {
  const at = task.recurrence === 'daily' ? (task.missedDates || []).indexOf(day) : -1;
  if (at === -1) return false;
  task.missedDates.splice(at, 1);
  task.lateDates = Object.assign({}, task.lateDates, { [day]: today });
  return true;
}

// Buckets decorated tasks into Daily / Weekly / Every 15 Days / Monthly / One-time groups (non-empty only).
function groupByRecurrence(decoratedTasks) {
  const buckets = {};
  decoratedTasks.forEach((t) => {
    const key = RECUR_META[t.recurrence] ? t.recurrence : 'none';
    (buckets[key] = buckets[key] || []).push(t);
  });
  return RECUR_GROUPS.map((g) => Object.assign({}, g, { tasks: buckets[g.key] || [] })).filter((g) => g.tasks.length);
}

function groupByStatus(decoratedTasks) {
  const buckets = {};
  STATUSES.forEach((s) => { buckets[s] = []; });
  decoratedTasks.forEach((t) => { (buckets[t.status] = buckets[t.status] || []).push(t); });
  return STATUSES.map((s) => ({ key: s, label: statusLabel(s), tasks: buckets[s] || [] }));
}

function summaryCards(decoratedTasks, employeeCount) {
  return {
    total: decoratedTasks.length,
    inProgress: decoratedTasks.filter((t) => t.status === 'progress').length,
    pendingReview: decoratedTasks.filter((t) => t.status === 'review').length,
    overdue: decoratedTasks.filter((t) => t.overdue).length,
    completed: decoratedTasks.filter((t) => t.status === 'completed').length,
    employeeCount: employeeCount
  };
}

function employeeSummaryCards(decoratedTasks) {
  return {
    total: decoratedTasks.length,
    inProgress: decoratedTasks.filter((t) => t.status === 'progress').length,
    changes: decoratedTasks.filter((t) => t.status === 'changes').length,
    overdue: decoratedTasks.filter((t) => t.overdue).length,
    completed: decoratedTasks.filter((t) => t.status === 'completed').length
  };
}

// Milestone tasks (not yet completed first), soonest due date first.
function milestoneTasks(decoratedTasks) {
  return decoratedTasks
    .filter((t) => t.isMilestone)
    .sort((a, b) => {
      if ((a.status === 'completed') !== (b.status === 'completed')) return a.status === 'completed' ? 1 : -1;
      return (a.dueDate || '').localeCompare(b.dueDate || '');
    });
}

function workloadData(decoratedTasks, employees) {
  const rows = employees.map((e) => {
    const mine = decoratedTasks.filter((t) => t.assignedTo === e.id);
    return {
      employee: e,
      active: mine.filter((t) => t.status !== 'completed').length,
      overdue: mine.filter((t) => t.overdue).length,
      completed: mine.filter((t) => t.status === 'completed').length
    };
  });
  const maxActive = Math.max(1, ...rows.map((r) => r.active));
  rows.forEach((r) => { r.pct = Math.round((r.active / maxActive) * 100); });
  return rows;
}

function reportsData(decoratedTasks, employees) {
  const total = decoratedTasks.length || 1;
  const byStatus = groupByStatus(decoratedTasks).map((g) => ({
    label: g.label, key: g.key, count: g.tasks.length, pct: Math.round((g.tasks.length / total) * 100)
  }));

  const wl = workloadData(decoratedTasks, employees);
  const maxCompleted = Math.max(1, ...wl.map((r) => r.completed));
  const completedByEmployee = wl.map((r) => ({
    label: r.employee.name, count: r.completed, pct: Math.round((r.completed / maxCompleted) * 100)
  }));
  const activeByEmployee = wl.map((r) => ({
    label: r.employee.name, count: r.active, pct: Math.min(100, Math.round((r.active / total) * 200))
  }));

  const completedCount = decoratedTasks.filter((t) => t.status === 'completed').length;
  const overdueCount = decoratedTasks.filter((t) => t.overdue).length;

  return {
    byStatus,
    completedByEmployee,
    activeByEmployee,
    completedCount,
    completedPct: Math.round((completedCount / total) * 100),
    overdueCount,
    overduePct: Math.round((overdueCount / total) * 100)
  };
}

function computeNextDueDate(dueDate, recurrence) {
  // Monthly recurs on the same day of the calendar month (clamped for short months),
  // not a flat +30 days — otherwise the due day drifts earlier every month it runs.
  if (recurrence === 'monthly') return addMonths(dueDate, 1);
  const days = RECUR_DAYS[recurrence] || 1;
  return addDays(dueDate, days);
}

// Daily tasks repeat forever, so completing one doesn't spawn a new row like
// other recurrences do (that would pile up old completed rows in All Tasks
// every single day). Instead the same task just resets back to To Do for the
// next day, keeping its id, comments, and reference files as one continuous task.
function resetDailyTask(task, today) {
  task.status = 'todo';
  task.completedAt = null;
  task.blocked = false;
  task.blockedReason = '';
  task.startDate = today;
  task.dueDate = computeNextDueDate(task.dueDate, 'daily');
  task.checklist = task.checklist.map((c) => ({ text: c.text, done: false }));
}

// If a Daily task's due date has fallen behind today (it wasn't completed on time),
// snap it back to due-today instead of letting it pile up as overdue forever — a Daily
// task is meant to always represent "today's" occurrence, not a missed deadline.
function isSunday(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).getDay() === 0;
}

function catchUpDailyTask(task, today, trackFrom) {
  if (task.recurrence !== 'daily' || !task.dueDate || task.dueDate >= today) return false;
  // Every day from the old due date up to yesterday that was never completed is a missed
  // day — record it before the reset wipes the evidence, so the admin's Missed Tasks page
  // can list it. Sundays are off days, and nothing before `trackFrom` (when tracking began)
  // is counted. Holidays are admin-defined and filtered when the page is built.
  const doneDates = task.completedDates || [];
  const missed = task.missedDates || [];
  let cursor = task.dueDate;
  let guard = 0;
  while (cursor < today && guard < 3660) {
    if ((!trackFrom || cursor >= trackFrom) && !isSunday(cursor) &&
        doneDates.indexOf(cursor) === -1 && missed.indexOf(cursor) === -1) missed.push(cursor);
    cursor = addDays(cursor, 1);
    guard++;
  }
  task.missedDates = missed;
  task.status = 'todo';
  task.completedAt = null;
  task.blocked = false;
  task.blockedReason = '';
  task.startDate = today;
  task.dueDate = today;
  task.checklist = (task.checklist || []).map((c) => ({ text: c.text, done: false }));
  return true;
}

function catchUpDailyTasks(tasks, today, trackFrom) {
  let changed = false;
  (tasks || []).forEach((t) => { if (catchUpDailyTask(t, today, trackFrom)) changed = true; });
  return changed;
}

// Marks a task completed; if it recurs, immediately creates the next occurrence
// (fresh To Do, unchecked checklist, no comments/blocked state). Returns the new task, or null.
function spawnRecurrence(db, task, today) {
  if (!task.recurrence || task.recurrence === 'none') return null;
  // A Weekly task with a day range (e.g. Mon-Wed) must keep that exact weekday
  // range on its next occurrence, shifted a full week forward — not reset to
  // "today", or approving it late (say on the Wednesday) would shrink the window.
  const isWeeklyRange = task.recurrence === 'weekly' && task.weeklyFromDay != null && task.weeklyToDay != null;
  // A Monthly task with a chosen day-of-month must keep targeting that exact day
  // every month — computeNextDueDate() would instead drift to whatever day the
  // last occurrence landed on (permanently stuck at 28 after one Feb clamp).
  const isMonthlyDay = task.recurrence === 'monthly' && task.monthlyDay != null;
  let nextStartDate = today;
  let nextDueDate = computeNextDueDate(task.dueDate, task.recurrence);
  if (isWeeklyRange) {
    nextStartDate = addDays(task.startDate, 7);
  } else if (isMonthlyDay) {
    nextDueDate = nextMonthlyOccurrence(task.monthlyDay, task.dueDate);
    nextStartDate = nextDueDate;
  }
  const newTask = {
    id: db.nextId.tasks++,
    title: task.title,
    description: task.description,
    assignedTo: task.assignedTo,
    assignedById: task.assignedById,
    assignedByName: task.assignedByName,
    priority: task.priority,
    status: 'todo',
    isMilestone: !!task.isMilestone,
    // The next occurrence of an employee's own task is still their own (and still review-free).
    isAdditional: task.isAdditional,
    adminEdited: task.adminEdited,
    recurrence: task.recurrence,
    weeklyFromDay: isWeeklyRange ? task.weeklyFromDay : undefined,
    weeklyToDay: isWeeklyRange ? task.weeklyToDay : undefined,
    monthlyDay: isMonthlyDay ? task.monthlyDay : undefined,
    startDate: nextStartDate,
    dueDate: nextDueDate,
    checklist: task.checklist.map((c) => ({ text: c.text, done: false })),
    files: task.files.slice(),
    comments: [],
    blocked: false,
    blockedReason: '',
    createdAt: new Date().toISOString(),
    completedAt: null
  };
  db.tasks.push(newTask);
  return newTask;
}

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function isoFromDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// The date of the given weekday (0=Sun..6=Sat) in the week that contains `todayIso`.
function dateForWeekday(todayIso, weekday) {
  const [y, m, d] = todayIso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + (weekday - dt.getDay()));
  return isoFromDate(dt);
}

// Turns a Weekly task's "From Day .. To Day" (0=Sun..6=Sat, fromDay <= toDay) into an actual
// startDate/dueDate pair. Uses the current week unless that window has already fully passed
// (today is after the To Day), in which case it rolls forward to next week's occurrence.
function computeWeeklyRange(fromDay, toDay, todayIso) {
  let startDate = dateForWeekday(todayIso, fromDay);
  let dueDate = dateForWeekday(todayIso, toDay);
  if (dueDate < todayIso) {
    startDate = addDays(startDate, 7);
    dueDate = addDays(dueDate, 7);
  }
  return { startDate, dueDate };
}

// The given day-of-month in year/month y/m, clamped to that month's last day
// (e.g. day 31 in February lands on the 28th/29th) so short months never overflow.
function dateForMonthDay(y, m, day) {
  const lastDay = new Date(y, m, 0).getDate();
  const dd = String(Math.min(day, lastDay)).padStart(2, '0');
  return `${y}-${String(m).padStart(2, '0')}-${dd}`;
}

// Turns a Monthly task's chosen day-of-month (1-31) into an actual date: this month's
// occurrence, unless that date has already passed today, in which case next month's.
function computeMonthlyOccurrence(day, todayIso) {
  const [y, m] = todayIso.split('-').map(Number);
  let occurrence = dateForMonthDay(y, m, day);
  if (occurrence < todayIso) {
    const nextMonth = m === 12 ? 1 : m + 1;
    const nextYear = m === 12 ? y + 1 : y;
    occurrence = dateForMonthDay(nextYear, nextMonth, day);
  }
  return occurrence;
}

// The next monthly occurrence after `fromIso`'s month, still targeting the same
// day-of-month — used when spawning the next occurrence so a day-31 task doesn't
// permanently drift to day-28 forever after one short February clamps it.
function nextMonthlyOccurrence(day, fromIso) {
  const [y, m] = fromIso.split('-').map(Number);
  const nextMonth = m === 12 ? 1 : m + 1;
  const nextYear = m === 12 ? y + 1 : y;
  return dateForMonthDay(nextYear, nextMonth, day);
}

function parseMonthParam(monthParam, todayIso) {
  if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) {
    const [y, m] = monthParam.split('-').map(Number);
    if (m >= 1 && m <= 12) return { y, m };
  }
  const [y, m] = todayIso.split('-').map(Number);
  return { y, m };
}

function monthParamStr(y, m) { return `${y}-${String(m).padStart(2, '0')}`; }

// Builds a Sun-Sat month grid for `monthParam` (YYYY-MM, defaults to today's month),
// bucketing decorated tasks onto every day they're due. A recurring task (Daily, Weekly, ...)
// is bucketed onto each occurrence day between its start and due date, not just the due date,
// since it needs to be worked/submitted on each of those days.
function buildMonthCalendar(decoratedTasks, monthParam, todayIso) {
  const { y, m } = parseMonthParam(monthParam, todayIso);
  const firstOfMonth = new Date(y, m - 1, 1);
  const gridStart = new Date(y, m - 1, 1 - firstOfMonth.getDay());
  const gridStartIso = isoFromDate(gridStart);
  const totalCells = firstOfMonth.getDay() + new Date(y, m, 0).getDate() <= 35 ? 35 : 42;
  const gridEndDate = new Date(gridStart);
  gridEndDate.setDate(gridStart.getDate() + totalCells - 1);
  const gridEndIso = isoFromDate(gridEndDate);

  const byDate = {};
  const addOnDate = (iso, t) => {
    if (iso < gridStartIso || iso > gridEndIso) return;
    (byDate[iso] = byDate[iso] || []).push(t);
  };

  decoratedTasks.forEach((t) => {
    // Daily tasks never end (they reset in place instead of finishing), so there's
    // no real due date to bound them by — show them on every grid day from their
    // start date onward, and keep doing so until the task itself is deleted.
    if (t.recurrence === 'daily') {
      const start = t.startDate || t.dueDate;
      if (!start || start > gridEndIso) return;
      let cursor = start > gridStartIso ? start : gridStartIso;
      const doneDates = t.completedDates || [];
      while (cursor <= gridEndIso) {
        // The task's own status only describes today's occurrence; every other day is
        // Completed only if it was actually completed on that date, otherwise To Do.
        let dayStatus;
        if (doneDates.indexOf(cursor) !== -1) dayStatus = 'completed';
        else if (cursor === todayIso) dayStatus = t.status;
        else dayStatus = 'todo';
        addOnDate(cursor, dayStatus === t.status ? t : Object.assign({}, t, {
          status: dayStatus,
          statusLabel: statusLabel(dayStatus),
          statusPill: statusPillClass(dayStatus)
        }));
        cursor = addDays(cursor, 1);
      }
      return;
    }
    if (!t.dueDate) return;
    const step = RECUR_DAYS[t.recurrence];
    if (!step) {
      addOnDate(t.dueDate, t);
      return;
    }
    const rangeStart = t.startDate && t.startDate <= t.dueDate ? t.startDate : t.dueDate;
    // A Weekly task's start/due span its selected day range (e.g. Mon-Wed) within the
    // same week, so every day in between must show it — stepping by the 7-day
    // recurrence interval here would skip the in-between days entirely.
    const bucketStep = t.recurrence === 'weekly' ? 1 : step;
    const seen = new Set();
    let cursor = rangeStart;
    let guard = 0;
    while (cursor <= t.dueDate && guard < 3660) {
      seen.add(cursor);
      addOnDate(cursor, t);
      cursor = addDays(cursor, bucketStep);
      guard++;
    }
    if (!seen.has(t.dueDate)) addOnDate(t.dueDate, t);
  });

  const cells = [];
  for (let i = 0; i < totalCells; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    const iso = isoFromDate(d);
    cells.push({
      iso,
      day: d.getDate(),
      inMonth: d.getMonth() === m - 1,
      isToday: iso === todayIso,
      tasks: (byDate[iso] || []).slice().sort((a, b) => (a.priority === b.priority ? 0 : a.priority === 'high' ? -1 : 1))
    });
  }

  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const prev = new Date(y, m - 2, 1);
  const next = new Date(y, m, 1);

  return {
    label: firstOfMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    monthParam: monthParamStr(y, m),
    prevParam: monthParamStr(prev.getFullYear(), prev.getMonth() + 1),
    nextParam: monthParamStr(next.getFullYear(), next.getMonth() + 1),
    weekdayLabels: WEEKDAY_LABELS,
    weeks
  };
}

// Flattens every Daily task's recorded missed days into one list (newest day first),
// optionally limited to one employee and/or a `from`/`to` stretch or the last `days` days.
function missedDailyEntries(decoratedTasks, opts, todayIso) {
  const o = opts || {};
  const since = o.days ? addDays(todayIso, -o.days) : null;
  const holidays = o.holidays || [];
  const rows = [];
  decoratedTasks.forEach((t) => {
    if (t.recurrence !== 'daily') return;
    if (o.employee && o.employee !== 'all' && String(t.assignedTo) !== String(o.employee)) return;
    (t.missedDates || []).forEach((iso) => {
      if (since && iso < since) return;
      if ((o.from && iso < o.from) || (o.to && iso > o.to)) return;
      if (isSunday(iso) || holidays.indexOf(iso) !== -1) return;
      rows.push({
        task: t,
        date: iso,
        dateLabel: formatIsoDate(iso),
        daysAgo: daysBetween(iso, todayIso)
      });
    });
  });
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.task.assigneeName.localeCompare(b.task.assigneeName));
}

// Every task finished after its day, newest first: a Daily task's missed days done afterwards, and other
// tasks done after their due date. The days asked for are the days the work was finished.
function lateEntries(decoratedTasks, opts, todayIso) {
  const o = opts || {};
  const since = o.days ? addDays(todayIso, -o.days) : o.from;
  const rows = [];
  decoratedTasks.forEach((t) => {
    if (o.employee && o.employee !== 'all' && String(t.assignedTo) !== String(o.employee)) return;
    const late = t.recurrence === 'daily' ? Object.entries(t.lateDates || {})
      : t.lateDays ? [[t.dueDate, isoFromDate(new Date(t.submittedAt || t.completedAt))]] : [];
    late.forEach(([due, done]) => {
      if ((since && done < since) || (o.to && done > o.to)) return;
      rows.push({ task: t, due, done, dueLabel: formatIsoDate(due), doneLabel: formatIsoDate(done), daysLate: daysBetween(due, done) });
    });
  });
  return rows.sort((a, b) => b.done.localeCompare(a.done) || b.daysLate - a.daysLate);
}

// Per-employee counts from missedDailyEntries() or lateEntries() rows, highest first.
function missedByEmployee(rows) {
  const byId = {};
  rows.forEach((r) => {
    const t = r.task;
    const e = byId[t.assignedTo] = byId[t.assignedTo] || { id: t.assignedTo, name: t.assigneeName, initials: t.assigneeInitials, count: 0 };
    e.count++;
  });
  return Object.keys(byId).map((k) => byId[k]).sort((a, b) => b.count - a.count);
}

// Month tracker for the Viewer page: one row per employee that has tasks, one dot per day.
// A day is 'missed' (red) if any task of theirs was left undone for it, 'done' (green) if they
// had tasks that day and finished all of them, and 'none' otherwise (nothing due, day off,
// still pending today, or in the future).
//  - Daily tasks use the recorded completedDates / missedDates (Sundays and holidays never count as missed).
//  - Every other task counts on its due date: completed = done, past due and not completed = missed.
function buildTrackerGrid(tasks, employees, monthParam, todayIso, holidays) {
  const { y, m } = parseMonthParam(monthParam, todayIso);
  const daysInMonth = new Date(y, m, 0).getDate();
  const off = holidays || [];
  const days = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    days.push({ n: d, iso, weekday: WEEKDAY_LABELS[new Date(y, m - 1, d).getDay()], isToday: iso === todayIso, isOff: isSunday(iso) || off.indexOf(iso) !== -1 });
  }

  const rows = employees.map((e) => {
    const mine = tasks.filter((t) => t.assignedTo === e.id);
    if (!mine.length) return null;
    let missedCount = 0;
    let doneCount = 0;
    const cells = days.map((day) => {
      const done = [];
      const missed = [];
      mine.forEach((t) => {
        if (t.recurrence === 'daily') {
          if ((t.completedDates || []).indexOf(day.iso) !== -1 || (t.lateDates || {})[day.iso] || (day.iso === todayIso && t.status === 'completed')) done.push(t.title);
          else if (!day.isOff && (t.missedDates || []).indexOf(day.iso) !== -1) missed.push(t.title);
        } else if (t.dueDate === day.iso) {
          if (t.status === 'completed') done.push(t.title);
          else if (day.iso < todayIso) missed.push(t.title);
        }
      });
      if (missed.length) { missedCount++; return { state: 'missed', tip: `${day.n} — Missed: ${missed.join(', ')}` }; }
      if (done.length) { doneCount++; return { state: 'done', tip: `${day.n} — All done: ${done.join(', ')}` }; }
      return { state: 'none', tip: '' };
    });
    return { employee: e, initials: initials(e.name), cells, missedCount, doneCount };
  }).filter(Boolean);

  const prev = new Date(y, m - 2, 1);
  const next = new Date(y, m, 1);
  return {
    label: new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    monthParam: monthParamStr(y, m),
    prevParam: monthParamStr(prev.getFullYear(), prev.getMonth() + 1),
    nextParam: monthParamStr(next.getFullYear(), next.getMonth() + 1),
    days, rows
  };
}

// Built once: it runs for every comment of every task, and building it is the slow part.
const COMMENT_DATE = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', year: 'numeric' });

function formatRelativeTime(iso) {
  if (!iso) return '';
  const then = new Date(iso);
  const diffMs = Date.now() - then.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return mins + ' minute' + (mins === 1 ? '' : 's') + ' ago';
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + ' hour' + (hours === 1 ? '' : 's') + ' ago';
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday, ' + then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (days < 7) return days + ' days ago';
  return COMMENT_DATE.format(then);
}

// Adds (or replaces) the `task=<id>` query param on a "back" URL (path + querystring, no task param).
function reopenUrl(backUrl, taskId) {
  // Only a path on this site: upload forms (multipart) skip the 'back' check in server.js.
  const base = typeof backUrl === 'string' && /^\/(?![/\\])/.test(backUrl) ? backUrl : '';
  return base + (base.indexOf('?') !== -1 ? '&' : '?') + 'task=' + taskId;
}

// Builds a new task from the Create Task form (shared by admins and department heads).
// Returns null when required fields are missing. Doesn't push it or bump nextId — caller does.
function buildTaskFromForm(body, assignedBy, today) {
  const { assignedTo, priority, recurrence, startDate, dueDate } = body;
  // Form fields can arrive as arrays/objects (title[]=x); anything but text counts as empty.
  const title = typeof body.title === 'string' ? body.title : '';
  const description = typeof body.description === 'string' ? body.description : '';

  // Daily tasks repeat forever, so a due date isn't meaningful up front. Weekly tasks
  // get their start/due dates computed from the chosen day range instead of typed in.
  // Monthly tasks get both dates computed from a chosen day-of-month (e.g. "the 12th").
  // Every-15-days tasks get their due date computed from the Start Date plus 15 days.
  // All of these skip the "due date required" check that applies to a plain one-time task.
  const isDaily = recurrence === 'daily';
  const isWeekly = recurrence === 'weekly';
  const isMonthly = recurrence === 'monthly';
  const isBiweekly = recurrence === 'biweekly';
  if (!title || !title.trim() || !assignedTo || (!isDaily && !isWeekly && !isMonthly && !isBiweekly && !dueDate)) {
    return null;
  }

  const checklistRaw = body.checklist;
  const checklistItems = Array.isArray(checklistRaw) ? checklistRaw : (checklistRaw ? [checklistRaw] : []);
  let finalStartDate = startDate || today;
  let finalDueDate = isDaily ? (dueDate || finalStartDate) : dueDate;
  let weeklyFromDay, weeklyToDay, monthlyDay;

  if (isWeekly) {
    const rawFrom = Number(body.weeklyFromDay);
    weeklyFromDay = Number.isInteger(rawFrom) && rawFrom >= 0 && rawFrom <= 6 ? rawFrom : new Date(today + 'T00:00:00').getDay();
    const rawTo = Number(body.weeklyToDay);
    weeklyToDay = Number.isInteger(rawTo) && rawTo >= weeklyFromDay && rawTo <= 6 ? rawTo : weeklyFromDay;
    const range = computeWeeklyRange(weeklyFromDay, weeklyToDay, today);
    finalStartDate = range.startDate;
    finalDueDate = range.dueDate;
  } else if (isMonthly) {
    const rawDay = Number(body.monthlyDay);
    monthlyDay = Number.isInteger(rawDay) && rawDay >= 1 && rawDay <= 31 ? rawDay : new Date(today + 'T00:00:00').getDate();
    finalStartDate = computeMonthlyOccurrence(monthlyDay, today);
    finalDueDate = finalStartDate;
  } else if (isBiweekly) {
    finalDueDate = computeNextDueDate(finalStartDate, recurrence);
  }

  return {
    title: title.trim(),
    description: (description || '').trim(),
    assignedTo: Number(assignedTo),
    assignedById: assignedBy.id,
    assignedByName: assignedBy.name,
    priority: ['high', 'medium', 'low'].includes(priority) ? priority : 'medium',
    status: 'todo',
    recurrence: RECUR_DAYS[recurrence] ? recurrence : 'none',
    weeklyFromDay: isWeekly ? weeklyFromDay : undefined,
    weeklyToDay: isWeekly ? weeklyToDay : undefined,
    monthlyDay: isMonthly ? monthlyDay : undefined,
    startDate: finalStartDate,
    dueDate: finalDueDate,
    checklist: checklistItems.filter((c) => typeof c === 'string' && c.trim()).map((text) => ({ text: text.trim(), done: false })),
    files: [],
    comments: [],
    blocked: false,
    blockedReason: '',
    isMilestone: !!body.isMilestone,
    createdAt: new Date().toISOString(),
    completedAt: null
  };
}

// Active employees in the same department as `head` (the head included) — who a
// department head may assign tasks to and whose tasks they see.
function departmentMembers(users, head) {
  if (!head || !head.department) return [];
  return users.filter((u) => u.active && u.role === 'employee' && u.department === head.department);
}

// ---- "My Day": what is on someone's plate today / tomorrow, and how they are doing ----

// A Daily task shows from its start date on (one added "for tomorrow" stays out of today).
function dailyLiveOn(t, day) { return t.recurrence === 'daily' && (t.startDate || day) <= day; }

// Tasks that fall on today's date and still need work: Daily tasks, anything due today, and
// anything unfinished from an earlier day — that carries forward here, flagged overdue.
// A Monthly/Weekly task due later (e.g. on the 30th) stays out until its own due date.
// A multi-day task is on the list every day from its start to its due date.
function runsOn(t, day) { return isMultiDay(t) && t.startDate <= day && day <= t.dueDate; }

function todaysFocus(decorated, today) {
  return decorated.filter((t) =>
    ['todo', 'progress', 'changes'].indexOf(t.status) !== -1 &&
    (dailyLiveOn(t, today) || t.dueDate === today || t.overdue || runsOn(t, today)));
}

// What is already lined up for tomorrow: Daily tasks (they reset overnight) and anything due then.
function tomorrowsTasks(decorated, today) {
  const tomorrow = addDays(today, 1);
  return decorated.filter((t) => dailyLiveOn(t, tomorrow) ||
    ((t.dueDate === tomorrow || runsOn(t, tomorrow)) && t.status !== 'completed' && t.status !== 'review'));
}

function doneToday(decorated, today) {
  return decorated.filter((t) => t.status === 'completed' && t.completedAt && isoFromDate(new Date(t.completedAt)) === today);
}

// date -> how many tasks were finished that day. A Daily task keeps one row forever, so its
// history lives in completedDates; every other task is one completed row with a completedAt.
function completionCounts(tasks) {
  const counts = {};
  const add = (d) => { counts[d] = (counts[d] || 0) + 1; };
  tasks.forEach((t) => {
    // A missed day done late counts on the day the work was really done.
    if (t.recurrence === 'daily') (t.completedDates || []).concat(Object.values(t.lateDates || {})).forEach(add);
    else if (t.status === 'completed' && t.completedAt) add(isoFromDate(new Date(t.completedAt)));
  });
  return counts;
}

// streak: working days in a row with at least one task finished (Sundays and holidays neither
// count nor break it; today only counts once something is done). week: finished in the last 7 days.
function offDayFn(offDays) { return (d) => isSunday(d) || (offDays || []).indexOf(d) !== -1; }

// Working days in a row with a finished task, counting back from `start` (off days are skipped).
function runFrom(counts, off, start) {
  let n = 0;
  let d = start;
  for (let guard = 0; guard < 3660; guard++, d = addDays(d, -1)) {
    if (counts[d]) n++;
    else if (!off(d)) break;
  }
  return n;
}

// Days that never break one person's streak: holidays, plus their own leave days — asked for
// (still waiting on the admin) or approved. A rejected request protects nothing.
function streakOffDays(db, userId) {
  return (db.holidays || []).concat((db.streakRequests || [])
    .filter((r) => r.userId === userId && r.status !== 'rejected').map((r) => r.date));
}

// If the last working day before today passed with nothing finished and that ended a streak:
// { date: that day, lost: how long the streak was }. Otherwise null.
function streakBreak(tasks, today, offDays) {
  const counts = completionCounts(tasks);
  const off = offDayFn(offDays);
  let gap = addDays(today, -1);
  for (let guard = 0; guard < 3660 && off(gap) && !counts[gap]; guard++) gap = addDays(gap, -1);
  if (counts[gap]) return null;
  const lost = runFrom(counts, off, addDays(gap, -1));
  return lost ? { date: gap, lost } : null;
}

// The missed working day that broke the streak, if asking for leave can still bring it back: the first one
// after the last finished task, up to 14 days ago (the limit for leave requests). Null while the streak is
// running, when there was none to lose, or once the admin has rejected leave for a missed day.
function leaveDay(tasks, today, offDays, rejected) {
  const counts = completionCounts(tasks);
  const off = offDayFn(offDays);
  let missed = null;
  for (let i = 1; i <= 14; i++) {
    const d = addDays(today, -i);
    if (counts[d]) return missed;
    if (off(d)) continue;
    if (rejected.includes(d)) return null;
    missed = d;
  }
  return null;
}

function streakStats(tasks, today, offDays) {
  const counts = completionCounts(tasks);
  const streak = runFrom(counts, offDayFn(offDays), counts[today] ? today : addDays(today, -1));
  let week = 0;
  for (let i = 0; i < 7; i++) week += counts[addDays(today, -i)] || 0;
  return { streak, week };
}

// This calendar month for one person: finished on time, finished after the due date, and still
// not done. A Daily task is on time when it is done on its day, late when a missed day is done afterwards; its missed
// days come from missedDates, minus holidays. Work waiting on the admin's review is not "missed".
function monthStats(tasks, today, holidays) {
  const month = today.slice(0, 7);
  const inMonth = (d) => !!d && d.slice(0, 7) === month;
  const off = holidays || [];
  let onTime = 0, late = 0, missed = 0;
  tasks.forEach((t) => {
    if (t.recurrence === 'daily') {
      onTime += (t.completedDates || []).filter(inMonth).length;
      late += Object.values(t.lateDates || {}).filter(inMonth).length;
      missed += (t.missedDates || []).filter((d) => inMonth(d) && off.indexOf(d) === -1).length;
    } else if (t.status === 'completed') {
      const done = t.completedAt ? isoFromDate(new Date(t.completedAt)) : '';
      if (inMonth(done)) { if (lateDays(t)) late++; else onTime++; }
    } else if (t.status !== 'review' && inMonth(t.dueDate) && t.dueDate < today) missed++;
  });
  return { onTime, late, missed, total: onTime + late + missed };
}

// One row per employee for the admin's Daily Summary, best last-7-days score first.
function daySummary(decorated, employees, today, offDaysFor) {
  return employees.map((e) => {
    const mine = decorated.filter((t) => t.assignedTo === e.id);
    return Object.assign({
      employee: e,
      done: doneToday(mine, today),
      pending: todaysFocus(mine, today),
      tomorrow: tomorrowsTasks(mine, today)
    }, streakStats(mine, today, offDaysFor(e.id)));
  }).sort((a, b) => b.week - a.week || b.streak - a.streak);
}

// Leaderboard for everyone: longest current streak first; ties go to more tasks finished this
// month, then more finished in all. A Daily task counts once for every day it was done.
function leaderboard(tasks, people, today, offDaysFor) {
  const month = today.slice(0, 7);
  return people.map((p) => {
    const mine = tasks.filter((t) => t.assignedTo === p.id);
    const counts = completionCounts(mine);
    const sum = (days) => days.reduce((n, d) => n + counts[d], 0);
    const days = Object.keys(counts);
    return {
      person: p,
      streak: streakStats(mine, today, offDaysFor(p.id)).streak,
      month: sum(days.filter((d) => d.slice(0, 7) === month)),
      total: sum(days)
    };
  }).sort((a, b) => b.streak - a.streak || b.month - a.month || b.total - a.total || a.person.name.localeCompare(b.person.name));
}

// Self-check: 3 working days in a row with Sunday 2026-11-29 in between, today not done yet.
(function () {
  const done = (d) => ({ recurrence: 'daily', completedDates: [d] });
  const s = streakStats([done('2026-11-27'), done('2026-11-28'), done('2026-11-30')], '2026-12-01', []);
  console.assert(s.streak === 3 && s.week === 3, 'streakStats self-check failed', s);
  // Nothing done on Tue 1 Dec: on the 2nd the 3-day streak is broken — unless the 1st was leave.
  const b = streakBreak([done('2026-11-27'), done('2026-11-28'), done('2026-11-30')], '2026-12-02', []);
  console.assert(b && b.date === '2026-12-01' && b.lost === 3, 'streakBreak self-check failed', b);
  const m = monthStats([
    { recurrence: 'daily', completedDates: ['2026-11-30', '2026-12-01'], missedDates: ['2026-12-02', '2026-12-03'] },
    { recurrence: 'none', status: 'completed', completedAt: '2026-12-04T06:00:00.000Z', dueDate: '2026-12-02' },
    { recurrence: 'none', status: 'todo', dueDate: '2026-12-03' },
    { recurrence: 'none', status: 'todo', dueDate: '2026-12-20' }
  ], '2026-12-05', ['2026-12-03']);
  console.assert(m.onTime === 1 && m.late === 1 && m.missed === 2, 'monthStats self-check failed', m);
  console.assert(streakBreak([done('2026-11-30')], '2026-12-02', ['2026-12-01']) === null, 'leave day should protect the streak');
  // Leaderboard: B's 2-day streak beats A's 3 tasks on one old day; C (nothing done) is last.
  const of = (id, dates) => ({ assignedTo: id, recurrence: 'daily', completedDates: dates });
  const lb = leaderboard([of(1, ['2026-11-20']), of(1, ['2026-11-20']), of(1, ['2026-11-20']), of(2, ['2026-11-30', '2026-12-01'])],
    [{ id: 1, name: 'A' }, { id: 3, name: 'C' }, { id: 2, name: 'B' }], '2026-12-01', () => []);
  console.assert(lb.map((r) => r.person.name).join('') === 'BAC' && lb[0].streak === 2 && lb[0].month === 1 && lb[1].total === 3, 'leaderboard self-check failed', lb);
  const dly = { id: 9, title: 'd', recurrence: 'daily', dueDate: '2026-12-09', status: 'todo', completedDates: ['2026-12-07'], missedDates: ['2026-12-08'] };
  const three = { id: 7, title: 't', recurrence: 'none', startDate: '2026-12-20', dueDate: '2026-12-22', status: 'todo' };
  console.assert(['2026-12-19', '2026-12-21', '2026-12-23'].map((d) => filterTasks([three], { from: d, to: d }, '2026-12-09').length).join('') === '010', 'multi-day date filter self-check failed');
  const span = (from, to) => filterTasks([three, dly], { from, to }, '2026-12-09').map((t) => t.id + t.status).join(' ');
  console.assert(span('2026-12-06', '2026-12-08') === '9todo' && span('2026-12-06', '2026-12-07') === '9completed' && span('2026-12-22', '') === '7todo' && span('', '2026-12-06') === '', 'date range self-check failed', span('2026-12-06', '2026-12-08'));
  const lateT = { id: 6, recurrence: 'daily', missedDates: ['2026-12-08'], completedDates: [], dueDate: '2026-12-09', status: 'todo', title: 'l' };
  const pend = taskCards([lateT], {}, '2026-12-09', []).map((t) => t.dueDate + t.status).join(' ');
  completeMissedDay(lateT, '2026-12-08', '2026-12-09');
  const fin = taskCards([lateT], {}, '2026-12-09', []).map((t) => t.dueDate + t.status + (t.lateDays || '')).join(' ');
  console.assert(pend === '2026-12-09todo 2026-12-08todo' && fin === '2026-12-09todo 2026-12-08completed1' && !lateT.missedDates.length, 'late self-check failed', pend, fin);
  console.assert(lateDays({ status: 'completed', dueDate: '2026-12-08', completedAt: '2026-12-10T06:00:00Z' }) === 2 && lateDays({ status: 'completed', dueDate: '2026-12-08', submittedAt: '2026-12-08T06:00:00Z', completedAt: '2026-12-10T06:00:00Z' }) === 0, 'lateDays self-check failed');
  const one = { id: 8, title: 'o', dueDate: '2026-12-01', status: 'completed', completedAt: '2026-12-07T10:00:00' };
  const on = (d) => filterTasks([dly, one], { from: d, to: d }, '2026-12-09').map((t) => t.id + t.status + (t.overdue ? '!' : '')).join(' ');
  console.assert(on('2026-12-07') === '9completed 8completed' && on('2026-12-08') === '9todo!' && on('2026-12-09') === '9todo' && on('2026-12-05') === '', 'date filter self-check failed', on('2026-12-07'), on('2026-12-08'));
})();

module.exports = {
  todaysFocus, tomorrowsTasks, doneToday, completionCounts, streakStats, streakBreak, leaveDay, streakOffDays, daySummary, monthStats, leaderboard,
  STATUSES, STEP_STATUSES, STATUS_META, RECUR_META, RECUR_DAYS, RECUR_GROUPS, WEEKDAY_LABELS,
  statusLabel, statusPillClass, priorityLabel, recurLabel, isReviewFreeRecurring, ownEditable, isoFromDate,
  initials, escapeHtml, isOverdue, overdueDays, employeeById,
  dayRange, taskCards, completeMissedDay, addComment, hasNewComment, markSeen, bellAlerts,
  decorate, decorateAll, filterTasks, groupByRecurrence, groupByStatus,
  summaryCards, employeeSummaryCards, workloadData, reportsData, milestoneTasks,
  computeNextDueDate, computeWeeklyRange, computeMonthlyOccurrence, spawnRecurrence, resetDailyTask, catchUpDailyTask, catchUpDailyTasks, formatRelativeTime, reopenUrl,
  buildTaskFromForm, departmentMembers,
  missedDailyEntries, lateEntries, missedByEmployee, buildTrackerGrid,
  buildMonthCalendar
};
