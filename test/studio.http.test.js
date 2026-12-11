// End-to-end HTTP tests: boots the real server.js against a throwaway COPY of db.json (via
// PMS_DB_FILE) with extra test logins, then drives it like a browser. The real db.json is only
// read, never written. Run with: npm test
// Times typed into forms are read in the PMS business time zone (server.js); the tests build
// their form values in the same zone so they behave the same on any machine.
process.env.TZ = 'Asia/Kolkata';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'db.json');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-studio-test-'));
const DB = path.join(TMP, 'db.json');
const PORT = 4100 + Math.floor(Math.random() * 800);
// Stand-in for the call-order-dashboard: placeholder numbers on the first call, real ones after.
let ordersCalls = 0;
const ordersStub = require('http').createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ orders: ordersCalls++ ? { total: 64, active: 56, cancelled: 5, instagram: 2, unfulfilled: 12, isMock: false } : { total: 64, isMock: true } }));
}).listen(PORT + 1000, '127.0.0.1');
test.after(() => ordersStub.close());
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'test-pass-123';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- fixture DB
const sourceText = fs.existsSync(SOURCE) ? fs.readFileSync(SOURCE, 'utf8') : '';
const sourceHash = sha(sourceText);
const seed = sourceText.trim() ? JSON.parse(sourceText) : { users: [], tasks: [], nextId: { users: 1, tasks: 1, todos: 1 } };
// Streak leave requests and dismissed "streak broken" screens of the real installation stay out of the tests.
delete seed.streakRequests;
delete seed.streakSeen;
// The tests start every page as "not connected to Instagram", whatever the real db.json has.
if (seed.socialStudio) {
  // Most tests exercise team access, so the Studio is open to the team here (tested separately).
  if (seed.socialStudio.settings) seed.socialStudio.settings.teamAccess = true;
  delete seed.socialStudio.instagram;
  delete seed.socialStudio.posts; // ...and with no posts read yet, even once the real app has synced some
  // ...and with no reels, schedules or schedule history of the real installation.
  seed.socialStudio.reels = [];
  seed.socialStudio.nextReelId = 1;
  seed.socialStudio.scheduleHistory = [];
  if (seed.socialStudio.contentSheet) seed.socialStudio.contentSheet.rows = [];
  if (seed.socialStudio.settings) delete seed.socialStudio.settings.publishingSchedule;
}
const hash = bcrypt.hashSync(PW, 4);
seed.nextId = seed.nextId || { users: 1, tasks: 1, todos: 1 };
seed.users = seed.users || [];
const U = {};
function addUser(key, name, role, extra) {
  const u = { id: seed.nextId.users++, name, email: `${key}@studio-test.local`, passwordHash: hash, role, active: true, ...(extra || {}) };
  seed.users.push(u);
  U[key] = u;
}
addUser('admin', 'Test Admin', 'admin');
['Bansi', 'Bhavin', 'Vishnu', 'Krutik', 'Dhara', 'Ashmita'].forEach((n) => addUser(n.toLowerCase(), n, 'employee', { department: 'Team Member', roleTitle: '', color: 'var(--info)' }));
addUser('viewer', 'Test Viewer', 'viewer');
addUser('other', 'Other Employee', 'employee', { department: 'Team Member', roleTitle: '', color: 'var(--info)' });
addUser('head', 'Dept Head', 'employee', { department: 'Team Member', roleTitle: '', color: 'var(--info)', isDeptHead: true });
fs.writeFileSync(DB, JSON.stringify(seed, null, 2));
const preBoot = JSON.parse(fs.readFileSync(DB, 'utf8'));
const readDb = () => JSON.parse(fs.readFileSync(DB, 'utf8'));

// ---------------------------------------------------------------- tiny browser
class Client {
  constructor() { this.cookies = new Map(); }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    set.forEach((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); });
  }
  async get(p) {
    const res = await fetch(BASE + p, { headers: { cookie: this.header() }, redirect: 'manual' });
    this.store(res);
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), type: res.headers.get('content-type') };
  }
  async post(p, form) {
    // Arrays become repeated fields (mon_slots=13:00&mon_slots=18:30), as a browser sends them.
    const body = new URLSearchParams();
    Object.entries(form).forEach(([k, v]) => (Array.isArray(v) ? v : [v]).forEach((x) => body.append(k, x)));
    const res = await fetch(BASE + p, { method: 'POST', headers: { cookie: this.header(), 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString(), redirect: 'manual' });
    this.store(res);
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  }
  async login(user) { const r = await this.post('/login', { email: user.email, password: PW }); assert.equal(r.status, 302, `login ${user.email}`); return r; }
  async csrf() { const r = await this.get('/social-media'); const m = r.text.match(/name="_csrf" value="([a-f0-9]+)"/); assert.ok(m, 'csrf token on page'); return m[1]; }
}
async function as(user) { const c = new Client(); await c.login(user); c.token = await c.csrf().catch(() => null); return c; }
const studio = () => readDb().socialStudio;
const reel = (id) => studio().reels.find((r) => r.id === id);
const flashOf = async (c, url) => { const r = await c.get(url); const m = r.text.match(/class="sm-flash (success|error|info)"[^>]*>([^<]*)/); return m ? { type: m[1], text: m[2] } : null; };
const localInput = (ms) => { const d = new Date(Date.now() + ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const HOUR = 3600000;

// ---------------------------------------------------------------- server lifecycle
let server;
test.before(async () => {
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), PMS_DB_FILE: DB, TZ: 'UTC', PMS_IG_SYNC: 'off', PMS_ORDERS_RETRY_MS: '1', PMS_ORDERS_URL: `http://127.0.0.1:${PORT + 1000}/api/summary`, PMS_IG_TOKENS_FILE: path.join(TMP, 'ig-tokens.json') }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderrText = '';
  server.stderr.on('data', (d) => { server.stderrText += d; });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 15000);
    server.stdout.on('data', (d) => { if (String(d).includes('PMS running')) { clearTimeout(t); resolve(); } });
    server.on('exit', (code) => reject(new Error(`server exited ${code}: ${server.stderrText}`)));
  });
});
test.after(() => {
  if (server) server.kill();
  fs.rmSync(TMP, { recursive: true, force: true });
});

// ---------------------------------------------------------------- tests
test('migration preserved every existing record and linked the six Studio members without new users', async () => {
  await new Client().get('/login'); // first request after boot already loaded/migrated
  const db = readDb();
  assert.equal(db.schemaVersion, 5);
  for (const k of ['users', 'departments', 'todos', 'holidays']) assert.deepEqual(db[k] || [], preBoot[k] || [], `${k} preserved`);
  assert.deepEqual(db.tasks.map((t) => [t.id, t.title, t.assignedTo]), (preBoot.tasks || []).map((t) => [t.id, t.title, t.assignedTo]), 'tasks preserved');
  if ((preBoot.schemaVersion || 1) >= 4) {
    // The source db was already migrated (the migration only auto-links once), so link the
    // test users the way an admin would: Settings → Studio members → Auto-link by name.
    assert.deepEqual(db.socialStudio, preBoot.socialStudio, 'existing Studio data untouched on boot');
    const admin = await as(U.admin);
    assert.equal((await admin.post('/social-media/settings/autolink', { _csrf: admin.token })).status, 303);
  }
  const links = Object.fromEntries(readDb().socialStudio.members.map((m) => [m.key, m.userId]));
  assert.deepEqual(links, { bansi: U.bansi.id, bhavin: U.bhavin.id, vishnu: U.vishnu.id, krutik: U.krutik.id, dhara: U.dhara.id, ashmita: U.ashmita.id });
  assert.equal(db.users.length, preBoot.users.length);
  assert.equal(sha(fs.readFileSync(SOURCE, 'utf8')), sourceHash, 'real db.json untouched');
});

test('existing login, logout and role dashboards still work', async () => {
  const bad = await new Client().post('/login', { email: U.admin.email, password: 'wrong' });
  assert.equal(bad.status, 200);
  assert.match(bad.text, /Invalid email or password/);
  const routes = {
    admin: ['/admin/dashboard', '/admin/tasks', '/admin/my-tasks', '/admin/todos', '/admin/review', '/admin/calendar', '/admin/announcements', '/admin/missed', '/admin/late', '/admin/workload', '/admin/reports', '/admin/settings', '/admin/settings?tab=departments', '/admin/day', '/admin/preview', '/admin/preview?show=broken', '/admin/preview?show=rejected', '/admin/preview?show=saved', '/admin/dashboard?view=kanban'],
    bansi: ['/employee/dashboard', '/employee/tasks', '/employee/todos', '/employee/calendar', '/employee/submitted', '/employee/completed', '/employee/tasks?view=kanban', '/employee/dashboard?view=kanban'],
    head: ['/employee/dashboard', '/employee/department'],
    viewer: ['/viewer/dashboard', '/viewer/tracker']
  };
  for (const [who, list] of Object.entries(routes)) {
    const c = new Client();
    const login = await c.login(U[who]);
    assert.ok(login.location.endsWith(who === 'admin' ? '/admin/dashboard' : who === 'viewer' ? '/viewer/dashboard' : '/employee/dashboard'));
    for (const p of list) assert.equal((await c.get(p)).status, 200, `${who} ${p}`);
    assert.equal((await c.get('/admin/dashboard')).status, who === 'admin' ? 200 : 403);
    const out = await c.post('/logout', {});
    assert.equal(out.status, 302);
    assert.equal((await c.get(list[0])).location, '/login', 'session ended on logout');
  }
});

test('general PMS task workflow, review and to-do list are unaffected', async () => {
  const admin = await as(U.admin);
  const emp = await as(U.bansi);
  const before = readDb().tasks.length;
  const today = new Date().toISOString().slice(0, 10);
  const r = await admin.post('/admin/tasks', { title: 'Regression task', description: 'x', assignedTo: String(U.bansi.id), priority: 'medium', recurrence: 'none', startDate: today, dueDate: today });
  assert.equal(r.status, 302);
  const task = readDb().tasks.find((t) => t.title === 'Regression task');
  assert.ok(task && readDb().tasks.length === before + 1);
  await emp.post(`/employee/tasks/${task.id}/start`, {});
  await emp.post(`/employee/tasks/${task.id}/submit-review`, {});
  assert.equal(readDb().tasks.find((t) => t.id === task.id).status, 'review');
  await admin.post(`/admin/tasks/${task.id}/approve`, {});
  assert.equal(readDb().tasks.find((t) => t.id === task.id).status, 'completed');
  await emp.post('/employee/todos', { text: 'Regression todo' });
  const todo = readDb().todos.find((t) => t.text === 'Regression todo' && t.userId === U.bansi.id);
  assert.ok(todo);
  await emp.post(`/employee/todos/${todo.id}/toggle`, {});
  assert.equal(readDb().todos.find((t) => t.id === todo.id).done, true);
  assert.equal(readDb().socialStudio.reels.length, 0, 'general tasks never create Studio records');
});

test('a comment shows as a notification and lifts its task to the top until the other person opens it', async () => {
  const admin = await as(U.admin);
  const emp = await as(U.bansi);
  const today = new Date().toISOString().slice(0, 10);
  await admin.post('/admin/tasks', { title: 'Commented task', description: 'x', assignedTo: String(U.bansi.id), priority: 'medium', recurrence: 'none', startDate: today, dueDate: today });
  const id = readDb().tasks.find((t) => t.title === 'Commented task').id;
  const lifted = /data-tk-pile="comments"/;

  await admin.post(`/admin/tasks/${id}/comment`, { text: 'Please <b>check</b>' });
  const list = (await emp.get('/employee/tasks')).text;
  assert.match(list, lifted);
  assert.match(list, /class="tk-cmt"[^]*?cmt-badge new[^]*?New 1</, 'count on the top corner of the card');
  assert.match(list, /class="bell-type">New comment/);
  assert.match(list, /Test Admin: Please &lt;b&gt;check/);
  assert.match((await emp.get('/leaderboard')).text, /class="bell-type">New comment/, 'bell works on every page');
  assert.match((await emp.get('/employee/tasks?view=kanban')).text, /cmt-badge new/);
  assert.doesNotMatch((await admin.get('/admin/tasks')).text, lifted, 'not for the person who wrote it');

  const opened = (await emp.get(`/employee/tasks?task=${id}`)).text;
  assert.match(opened, /href="#taskComments"/);
  assert.doesNotMatch(opened, lifted);

  await emp.post(`/employee/tasks/${id}/comment`, { text: 'Done sir' });
  assert.match((await admin.get('/admin/tasks')).text, lifted);
  assert.doesNotMatch((await admin.get(`/admin/tasks?task=${id}`)).text, lifted);

  await admin.post(`/admin/tasks/${id}/request-changes`, { feedback: 'Redo it' });
  assert.match((await emp.get('/employee/dashboard')).text, /class="bell-type">Changes requested/);
  await admin.post(`/admin/tasks/${id}/delete`, {});
});

test('an employee adds, edits and deletes their own tasks; repeats roll over; an admin edit locks the task', async () => {
  const admin = await as(U.admin);
  const emp = await as(U.bansi);
  const byTitle = (title) => readDb().tasks.filter((t) => t.title === title);
  const tomorrow = new Date(Date.now() + 24 * HOUR).toISOString().slice(0, 10);

  await emp.post('/employee/tasks', { title: 'Own one-time', recurrence: 'none', dueDate: tomorrow, assignedTo: String(U.admin.id) });
  let own = byTitle('Own one-time')[0];
  assert.ok(own.isAdditional);
  assert.equal(own.assignedTo, U.bansi.id, 'always assigned to themselves, whatever the form says');
  assert.equal(own.dueDate, tomorrow);
  assert.match((await emp.get('/employee/dashboard')).text, /Own one-time/, 'shows in the Tomorrow column');

  await emp.post(`/employee/tasks/${own.id}/update`, { title: 'Own renamed', dueDate: '2030-01-01' });
  assert.equal(byTitle('Own renamed').length, 1);
  assert.equal(byTitle('Own renamed')[0].dueDate, tomorrow, 'only the admin can move a due date');
  await admin.post(`/admin/tasks/${own.id}/update`, { title: 'Admin version' });
  await emp.post(`/employee/tasks/${own.id}/update`, { title: 'Sneaky' });
  await emp.post(`/employee/tasks/${own.id}/delete`, {});
  own = byTitle('Admin version')[0];
  assert.ok(own && own.adminEdited, 'after an admin edit the employee can neither edit nor delete');

  // The admin's change sits on the employee's bell until they open the task.
  assert.match((await emp.get('/employee/dashboard')).text, /class="bell-count">1</);
  assert.doesNotMatch((await emp.get(`/employee/tasks?task=${own.id}`)).text, /class="bell-count"/);
  assert.ok(!byTitle('Admin version')[0].adminChangeUnseen);

  // An own task is started, then completed, from its card; it shows on the admin's Daily Summary.
  await emp.post('/employee/tasks', { title: 'Own quick' });
  const quickButton = async (page) => (await emp.get(page)).text.match(new RegExp(`tasks/${byTitle('Own quick')[0].id}/(start|complete-direct)"`))[1];
  for (const page of ['/employee/dashboard', '/employee/tasks']) assert.equal(await quickButton(page), 'start');
  const started = await emp.post(`/employee/tasks/${byTitle('Own quick')[0].id}/start`, { stay: '1', back: '/employee/dashboard' });
  assert.equal(started.location, '/employee/dashboard', 'starting from a card stays on the list');
  for (const page of ['/employee/dashboard', '/employee/tasks']) assert.equal(await quickButton(page), 'complete-direct');
  const quick = await emp.post(`/employee/tasks/${byTitle('Own quick')[0].id}/complete-direct`, { stay: '1', back: '/employee/dashboard' });
  assert.equal(quick.location, '/employee/dashboard?cheer=1', 'lands back on the dashboard with the confetti flag');
  assert.equal(byTitle('Own quick')[0].status, 'completed');
  assert.match((await emp.get('/employee/dashboard')).text, /1-day streak/);
  assert.match((await emp.get('/employee/dashboard')).text, /This month[^]*month-tile ok"><b>[1-9]d*<.b><span>Completed on time/, 'the finished task counts in This month');
  assert.match((await admin.get('/admin/day')).text, /Own quick/);

  await emp.post('/employee/tasks', { title: 'Own weekly', recurrence: 'weekly', weeklyFromDay: '1' });
  const weekly = byTitle('Own weekly')[0];
  await emp.post(`/employee/tasks/${weekly.id}/start`, {});
  await emp.post(`/employee/tasks/${weekly.id}/complete-direct`, {});
  const next = byTitle('Own weekly').find((t) => t.id !== weekly.id);
  assert.equal(byTitle('Own weekly')[0].status, 'completed');
  assert.ok(next && next.status === 'todo' && next.isAdditional && next.dueDate > weekly.dueDate, 'next week lined up, still their own');

  // A task over several days: on today's list with a progress slider; the daily update reaches the admin.
  const today = new Date().toISOString().slice(0, 10);
  const plus2 = new Date(Date.now() + 2 * 24 * HOUR).toISOString().slice(0, 10);
  await emp.post('/employee/tasks', { title: 'Own three-day', recurrence: 'none', dueDate: today, tillDate: plus2 });
  let multi = byTitle('Own three-day')[0];
  assert.deepEqual([multi.startDate, multi.dueDate], [today, plus2]);
  assert.match((await emp.get('/employee/dashboard')).text, /Own three-day[^]*Day 1 of 3[^]*tasks\/\d+\/progress/);
  await emp.post(`/employee/tasks/${multi.id}/progress`, { pct: '25', note: 'Slides 1 to 8 done' });
  await emp.post(`/employee/tasks/${multi.id}/progress`, { pct: 'lots', note: 'ignored' });
  await emp.post(`/employee/tasks/${multi.id}/progress`, { pct: '140', note: 'ignored' });
  multi = byTitle('Own three-day')[0];
  assert.deepEqual([multi.progress, multi.status, multi.progressLog.length, multi.progressLog[0].note], [25, 'progress', 1, 'Slides 1 to 8 done']);
  assert.match((await admin.get('/admin/day')).text, /Own three-day[^]*25%[^]*Slides 1 to 8 done/);
  const fin = await emp.post(`/employee/tasks/${multi.id}/progress`, { pct: '100', note: 'All done', back: '/employee/dashboard' });
  assert.equal(fin.location, '/employee/dashboard?cheer=1');
  assert.equal(byTitle('Own three-day')[0].status, 'completed', '100% finishes an own task');
  // An admin-assigned task at 100% goes to review instead.
  await admin.post('/admin/tasks', { title: 'Assigned three-day', assignedTo: String(U.bansi.id), priority: 'medium', recurrence: 'none', startDate: today, dueDate: plus2 });
  await emp.post(`/employee/tasks/${byTitle('Assigned three-day')[0].id}/progress`, { pct: '100', note: 'Ready' });
  assert.equal(byTitle('Assigned three-day')[0].status, 'review');

  // Hostile input: an off-site `back` is ignored, and a non-text title is refused, not a crash.
  const evil = await emp.post('/employee/tasks', { title: 'Own safe', back: 'https://evil.example/' });
  assert.equal(evil.location, '/employee/tasks');
  const before = readDb().tasks.length;
  assert.equal((await emp.post('/employee/tasks', { 'title[]': 'x', 'checklist[a]': 'b' })).status, 302);
  assert.equal(readDb().tasks.length, before);

  // A Daily task that starts tomorrow can't be completed today.
  await emp.post('/employee/tasks', { title: 'Own daily later', recurrence: 'daily', dueDate: tomorrow });
  const later = byTitle('Own daily later')[0];
  assert.equal(later.startDate, tomorrow);
  await emp.post(`/employee/tasks/${later.id}/complete-direct`, {});
  assert.equal(byTitle('Own daily later')[0].status, 'todo');

  await emp.post('/employee/tasks', { title: 'Own temp' });
  await emp.post(`/employee/tasks/${byTitle('Own temp')[0].id}/delete`, {});
  assert.equal(byTitle('Own temp').length, 0);
  const assigned = byTitle('Regression task')[0];
  await emp.post(`/employee/tasks/${assigned.id}/delete`, {});
  assert.equal(byTitle('Regression task').length, 1, 'an admin-assigned task cannot be deleted by the employee');
});

test('a broken streak shows once; a leave request holds it until the admin accepts or rejects', async () => {
  const admin = await as(U.admin);
  const emp = await as(U.vishnu);
  const iso = (d) => d.toISOString().slice(0, 10);
  const workdayBefore = (d) => { const x = new Date(d); do { x.setUTCDate(x.getUTCDate() - 1); } while (x.getUTCDay() === 0); return x; };
  const gap = workdayBefore(new Date());   // nothing done here...
  const prev = workdayBefore(gap);         // ...but a task was done the working day before
  const db = readDb();
  db.tasks.push({ id: db.nextId.tasks++, title: 'Streak daily', description: '', assignedTo: U.vishnu.id, assignedById: U.admin.id, assignedByName: 'Test Admin',
    priority: 'medium', status: 'todo', recurrence: 'daily', startDate: iso(new Date()), dueDate: iso(new Date()), completedDates: [iso(prev)],
    checklist: [], files: [], comments: [], blocked: false, blockedReason: '', isMilestone: false, createdAt: new Date().toISOString(), completedAt: null });
  fs.writeFileSync(DB, JSON.stringify(db, null, 2));
  const dash = async () => (await emp.get('/employee/dashboard')).text;
  const leaveButton = /id="openLeaveBtn"/;

  const other = await as(U.other); // never had a streak to lose
  assert.doesNotMatch((await other.get('/employee/dashboard')).text, leaveButton);
  assert.match(await dash(), leaveButton);
  assert.match(await dash(), new RegExp(`id="leaveDate" value="${iso(gap)}"`));
  assert.match(await dash(), /Streak broken![^]*1-day streak/);
  // Asking for leave on that day holds the streak while the admin decides.
  await emp.post('/employee/streak/leave', { date: iso(gap), reason: 'Sick' });
  await emp.post('/employee/streak/leave', { date: iso(gap), reason: 'Again' }); // one request per day
  assert.equal(readDb().streakRequests.filter((r) => r.userId === U.vishnu.id).length, 1);
  assert.doesNotMatch(await dash(), /Streak broken!/);
  assert.match(await dash(), /Leave request waiting for admin/);
  assert.doesNotMatch(await dash(), leaveButton, 'already asked');
  assert.match((await admin.get('/admin/day')).text, /Vishnu &middot; leave on[^]*Sick/);
  assert.equal((await emp.post(`/admin/streak-requests/${readDb().streakRequests.find((r) => r.userId === U.vishnu.id).id}/approve`, {})).status, 403, 'only the admin decides');
  // Rejected: the streak is broken after all, and the screen says why. Dismissing it is remembered.
  await admin.post(`/admin/streak-requests/${readDb().streakRequests.find((r) => r.userId === U.vishnu.id).id}/reject`, {});
  assert.match(await dash(), /Streak broken![^]*Admin rejected your leave request/);
  assert.doesNotMatch(await dash(), leaveButton, 'admin already said no');
  await emp.post('/employee/streak/seen', { date: iso(gap) });
  assert.doesNotMatch(await dash(), /Streak broken!/);
  // Accepted leave is recorded as approved; junk dates and empty reasons are ignored.
  const future = iso(new Date(Date.now() + 2 * 24 * HOUR));
  await emp.post('/employee/streak/leave', { date: future, reason: 'Wedding' });
  await emp.post('/employee/streak/leave', { date: '2020-01-01', reason: 'too old' });
  await emp.post('/employee/streak/leave', { date: iso(new Date(Date.now() + 3 * 24 * HOUR)), reason: '   ' });
  const mine = readDb().streakRequests.filter((r) => r.userId === U.vishnu.id);
  assert.equal(mine.length, 2);
  await admin.post(`/admin/streak-requests/${mine[1].id}/approve`, {});
  assert.equal(readDb().streakRequests.find((r) => r.id === mine[1].id).status, 'approved');
  // The employee gets the "Streak saved!" screen once.
  assert.match(await dash(), /Streak saved![^]*Admin approved your leave/);
  assert.doesNotMatch(await dash(), /Streak saved!/);
});

test('Studio appears in the sidebar only for users who can open it', async () => {
  for (const who of ['admin', 'bansi', 'dhara', 'viewer']) {
    const c = await as(U[who]);
    const home = await c.get(who === 'admin' ? '/admin/dashboard' : who === 'viewer' ? '/viewer/dashboard' : '/employee/dashboard');
    assert.match(home.text, /href="\/social-media"/, `${who} sees the Studio link`);
    const page = await c.get('/social-media');
    assert.equal(page.status, 200);
    assert.match(page.text, /DEMO DATA — INSTAGRAM NOT CONNECTED/);
    assert.equal((page.text.match(/nav-sub-link/g) || []).length, 12, 'all 12 Studio screens in the sidebar');
  }
  const other = new Client();
  await other.login(U.other);
  assert.doesNotMatch((await other.get('/employee/dashboard')).text, /href="\/social-media"/);
  assert.equal((await other.get('/social-media')).status, 403);
  assert.equal((await new Client().get('/social-media')).location, '/login');
});

let reelId;
test('end-to-end reel workflow over HTTP persists server-side', async () => {
  const admin = await as(U.admin);
  const bansi = await as(U.bansi);
  const krutik = await as(U.krutik);
  const created = await admin.post('/social-media/reels', { _csrf: admin.token, title: 'Navratri <script>alert(1)</script> blouse reel', pageId: 'product', priority: 'High', idea: 'Hook + 3 shots', prepNotes: 'Bring red fabric', caption: 'cap', shootAt: localInput(3 * HOUR), hasPublishAt: '1', publishAt: localInput(72 * HOUR) });
  assert.equal(created.status, 303);
  reelId = Number(created.location.split('/').pop());
  let r = reel(reelId);
  assert.equal(r.shootOwner, null);
  assert.equal(r.editingDeadline, new Date(Date.parse(r.publishAt) - 24 * HOUR).toISOString(), 'editing deadline saved as publish − 24h');
  assert.ok(r.publishAt);

  const page = await bansi.get(`/social-media/reels/${reelId}`);
  assert.match(page.text, /Navratri &lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'user content is escaped');
  assert.doesNotMatch(page.text, /<script>alert\(1\)<\/script>/);

  assert.equal((await bansi.post(`/social-media/reels/${reelId}/claim-shoot`, { _csrf: bansi.token })).status, 303);
  assert.equal(reel(reelId).shootOwner, U.bansi.id);
  await krutik.post(`/social-media/reels/${reelId}/claim-shoot`, { _csrf: krutik.token, returnTo: '/social-media/shoots' });
  assert.equal(reel(reelId).shootOwner, U.bansi.id, 'duplicate claim refused');
  assert.match((await flashOf(krutik, '/social-media/shoots')).text, /Already claimed by Bansi/);

  await bansi.post(`/social-media/reels/${reelId}/complete-shoot`, { _csrf: bansi.token, notes: 'All shots done' });
  r = reel(reelId);
  assert.equal(r.shoot.status, 'Completed');
  assert.equal(r.shoot.rawSubmitted, false);
  await krutik.post(`/social-media/reels/${reelId}/claim-edit`, { _csrf: krutik.token });
  assert.equal(reel(reelId).editor, null, 'editing blocked until raw footage is ready');
  await bansi.post(`/social-media/reels/${reelId}/raw-ready`, { _csrf: bansi.token });
  await krutik.post(`/social-media/reels/${reelId}/claim-edit`, { _csrf: krutik.token });
  assert.equal(reel(reelId).editor, U.krutik.id);
  await krutik.post(`/social-media/reels/${reelId}/complete-edit`, { _csrf: krutik.token, notes: 'Final cut' });
  assert.equal(reel(reelId).publishing.status, 'Ready to Publish');
  await bansi.post(`/social-media/reels/${reelId}/schedule`, { _csrf: bansi.token, publishAt: localInput(72 * HOUR) });
  assert.equal(reel(reelId).publishing.status, 'Scheduled');
  assert.equal(reel(reelId).publishingOwner, null, 'scheduling does not set a publisher');

  // Publishing needs the real URL and time.
  await bansi.post(`/social-media/reels/${reelId}/publish`, { _csrf: bansi.token, postUrl: '', publishedAt: localInput(0) });
  assert.equal(reel(reelId).publishing.status, 'Scheduled');
  await bansi.post(`/social-media/reels/${reelId}/publish`, { _csrf: bansi.token, postUrl: 'https://www.instagram.com/reel/C0ffee123/', publishedAt: localInput(0), notes: 'Posted from phone' });
  r = reel(reelId);
  assert.equal(r.publishing.status, 'Published');
  assert.equal(r.publishingOwner, U.bansi.id);
  assert.equal(r.publishing.postUrl, 'https://www.instagram.com/reel/C0ffee123/');

  // Persisted across logout/login.
  await bansi.post('/logout', {});
  const again = await as(U.bansi);
  const detail = await again.get(`/social-media/reels/${reelId}?tab=activity`);
  assert.match(detail.text, /confirmed the reel as published/);
  assert.match(detail.text, /claimed shooting/);
  assert.match((await again.get('/social-media/publishing?tab=Published')).text, /C0ffee123/);
  assert.match((await again.get('/social-media/ranking')).text, /Bansi/);
});

test('Dhara and Ashmita can view preparation info but every direct POST is rejected', async () => {
  const admin = await as(U.admin);
  const made = await admin.post('/social-media/reels', { _csrf: admin.token, title: 'Stencil prep reel', pageId: 'stencil', priority: 'Medium', idea: 'Rangoli stencil close-ups', prepNotes: 'White chalk powder, black board', shootAt: localInput(26 * HOUR) });
  const id = Number(made.location.split('/').pop());
  for (const who of ['dhara', 'ashmita']) {
    const c = await as(U[who]);
    const ov = await c.get('/social-media');
    assert.match(ov.text, /Upcoming shoots/);
    if (who === 'dhara') {
      assert.match(ov.text, /Stencil prep reel/, 'Dhara sees Stencil preparation');
      assert.match(ov.text, /White chalk powder/);
    }
    const detail = await c.get(`/social-media/reels/${id}?tab=details`);
    assert.match(detail.text, /White chalk powder, black board/);
    assert.doesNotMatch(detail.text, /data-sm-modal=|Take Shoot Task/, 'no task controls rendered');
    const snapshot = JSON.stringify(studio());
    const usersBefore = JSON.stringify(readDb().users);
    const attempts = [
      ['/social-media/reels', { title: 'x', pageId: 'stencil', shootAt: localInput(HOUR) }],
      [`/social-media/reels/${id}/claim-shoot`, {}],
      [`/social-media/reels/${id}/complete-shoot`, { rawSubmitted: 'on' }],
      [`/social-media/reels/${id}/raw-ready`, {}],
      [`/social-media/reels/${id}/claim-edit`, {}],
      [`/social-media/reels/${id}/update`, { title: 'hacked', pageId: 'stencil', shootAt: localInput(HOUR) }],
      [`/social-media/reels/${id}/delete`, {}],
      [`/social-media/reels/${id}/assign`, { stage: 'Shoot', memberKey: who, reason: 'x' }],
      [`/social-media/reels/${id}/blocker`, { stage: 'Shoot', reason: 'x' }],
      [`/social-media/reels/${id}/toggle-script`, {}],
      [`/social-media/reels/${reelId}/reopen-edit`, { reason: 'x' }],
      [`/social-media/reels/${reelId}/publish`, { postUrl: 'https://www.instagram.com/reel/x', publishedAt: localInput(0) }],
      [`/social-media/reels/${id}/schedule`, { publishAt: localInput(HOUR) }],
      [`/social-media/reels/${id}/notes`, { stage: 'Shoot', notes: 'x' }],
      ['/social-media/settings/targets', { target_product: '1' }],
      ['/social-media/settings/teams', { team_stencil: who }],
      ['/social-media/settings/members', { [`member_${who}`]: String(U.admin.id) }],
      ['/social-media/settings/autolink', {}]
    ];
    for (const [url, body] of attempts) {
      const res = await c.post(url, { _csrf: c.token, ...body });
      assert.equal(res.status, 403, `${who} POST ${url}`);
    }
    assert.equal(JSON.stringify(studio()), snapshot, `${who}: Studio data unchanged`);
    assert.equal(JSON.stringify(readDb().users), usersBefore, `${who}: users unchanged`);
    // Personal preferences are still allowed.
    assert.equal((await c.post('/social-media/range', { _csrf: c.token, preset: 'last-30', returnTo: '/social-media' })).status, 303);
  }
  const viewer = await as(U.viewer);
  assert.equal((await viewer.post(`/social-media/reels/${id}/claim-shoot`, { _csrf: viewer.token })).status, 403);
});

test('Dhara and Ashmita never appear in rankings, scores or ranking charts', async () => {
  const admin = await as(U.admin);
  for (const p of ['/social-media/ranking', '/social-media/ranking?board=editing', '/social-media/reports']) {
    const html = (await admin.get(p)).text;
    const board = html.slice(html.indexOf('<div class="container'));
    for (const name of ['Bansi', 'Bhavin', 'Vishnu', 'Krutik']) assert.match(board, new RegExp(name), `${name} on ${p}`);
    assert.doesNotMatch(board.replace(/<nav class="sm-crumbs[\s\S]*?<\/nav>/, ''), /Dhara|Ashmita/, `${p} has no Dhara/Ashmita`);
  }
  const csv = await admin.get('/social-media/reports/export/employee-contribution.csv');
  assert.match(csv.type, /text\/csv/);
  assert.doesNotMatch(csv.text, /Dhara|Ashmita/);
  assert.match(csv.text, /Bansi/);
});

test('CSRF, invalid transitions, invalid input and open redirects are rejected safely', async () => {
  const bansi = await as(U.bansi);
  const admin = await as(U.admin);
  const before = JSON.stringify(studio());
  assert.equal((await bansi.post(`/social-media/reels/${reelId}/claim-shoot`, {})).status, 403, 'missing CSRF token');
  assert.equal((await bansi.post(`/social-media/reels/${reelId}/claim-shoot`, { _csrf: 'f'.repeat(48) })).status, 403, 'wrong CSRF token');
  assert.equal(JSON.stringify(studio()), before);
  // Published reel: further transitions are refused (409 → flash error, no change).
  const res = await bansi.post(`/social-media/reels/${reelId}/claim-shoot`, { _csrf: bansi.token, returnTo: 'https://evil.example.com/' });
  assert.equal(res.status, 303);
  assert.equal(res.location, `/social-media/reels/${reelId}`, 'external returnTo ignored');
  assert.equal((await flashOf(bansi, `/social-media/reels/${reelId}`)).type, 'error');
  await admin.post(`/social-media/reels/${reelId}/reopen-edit`, { _csrf: admin.token, reason: 'x' });
  assert.equal(reel(reelId).publishing.status, 'Published', 'cannot reopen a published reel');
  assert.equal((await bansi.post('/social-media/reels/99999/claim-shoot', { _csrf: bansi.token })).status, 404);
  assert.equal((await bansi.post(`/social-media/reels/${reelId}/not-an-action`, { _csrf: bansi.token })).status, 404);
  const bad = await admin.post('/social-media/reels', { _csrf: admin.token, title: '', pageId: 'product', shootAt: localInput(HOUR) });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /Reel title is required/);
  const bad2 = await admin.post('/social-media/reels', { _csrf: admin.token, title: 'x', pageId: 'instagram-hack', shootAt: localInput(HOUR) });
  assert.equal(bad2.status, 400);
  assert.equal(JSON.stringify(studio()), before, 'nothing saved by rejected requests');
});

test('editing eligibility over HTTP follows page teams', async () => {
  const admin = await as(U.admin);
  const bhavin = await as(U.bhavin);
  const krutik = await as(U.krutik);
  const made = await admin.post('/social-media/reels', { _csrf: admin.token, title: 'Butterpaper tutorial', pageId: 'butterpaper', priority: 'Low', shootAt: localInput(5 * HOUR) });
  const id = Number(made.location.split('/').pop());
  await bhavin.post(`/social-media/reels/${id}/claim-shoot`, { _csrf: bhavin.token });
  await bhavin.post(`/social-media/reels/${id}/complete-shoot`, { _csrf: bhavin.token, rawSubmitted: 'on' });
  assert.equal((await krutik.post(`/social-media/reels/${id}/claim-edit`, { _csrf: krutik.token })).status, 403, 'Krutik is not an editor for Butterpaper');
  await bhavin.post(`/social-media/reels/${id}/claim-edit`, { _csrf: bhavin.token });
  assert.equal(reel(id).editor, U.bhavin.id);
  // Reassignment by the admin needs a reason and an eligible editor; release goes back to the pool.
  await admin.post(`/social-media/reels/${id}/assign`, { _csrf: admin.token, stage: 'Editing', memberKey: 'krutik', reason: 'try' });
  assert.equal(reel(id).editor, U.bhavin.id, 'ineligible reassignment refused');
  await bhavin.post(`/social-media/reels/${id}/release-edit`, { _csrf: bhavin.token });
  assert.equal(reel(id).editor, null);
  const hist = reel(id).ownershipHistory.map((o) => [o.stage, o.from, o.to]);
  assert.deepEqual(hist.slice(-2), [['Editing', null, U.bhavin.id], ['Editing', U.bhavin.id, null]]);
});

test('admin settings and member links are validated and never create users', async () => {
  const admin = await as(U.admin);
  const bansi = await as(U.bansi);
  const usersBefore = JSON.stringify(readDb().users);
  assert.equal((await bansi.post('/social-media/settings/targets', { _csrf: bansi.token, target_product: '5' })).status, 403, 'members cannot change targets');
  await admin.post('/social-media/settings/targets', { _csrf: admin.token, target_product: '25', target_farma: '18', target_stencil: '300', target_butterpaper: 'abc' });
  assert.deepEqual(studio().settings.targets, { product: 25, farma: 18, stencil: 20, butterpaper: 20 });
  await admin.post('/social-media/settings/members', { _csrf: admin.token, member_dhara: String(U.bansi.id) });
  assert.equal(studio().members.find((m) => m.key === 'dhara').userId, U.dhara.id, 'one user cannot fill two slots');
  await admin.post('/social-media/settings/members', { _csrf: admin.token, member_dhara: '999999' });
  assert.equal(studio().members.find((m) => m.key === 'dhara').userId, U.dhara.id, 'unknown user refused');
  await admin.post('/social-media/settings/weights', { _csrf: admin.token, reset: '1' });
  assert.deepEqual(studio().settings.weights, { onTime: 35, shootDelivery: 25, editing: 25, publishing: 15 });
  await admin.post('/social-media/settings/restore-teams', { _csrf: admin.token });
  assert.deepEqual(studio().settings.pageTeams, { product: ['bansi', 'krutik'], farma: ['bansi', 'vishnu'], stencil: ['dhara', 'bhavin'], butterpaper: ['ashmita', 'bhavin'] });
  assert.equal(JSON.stringify(readDb().users), usersBefore, 'no user record changed');
  const emails = readDb().users.map((u) => u.email.toLowerCase());
  assert.equal(new Set(emails).size, emails.length, 'no duplicate accounts');
  assert.equal(readDb().users.filter((u) => /^bansi$/i.test(u.name)).length, 1);
});

test('Instagram connection is admin-only and starts as demo data', async () => {
  const admin = await as(U.admin);
  const settings = await admin.get('/social-media/settings');
  assert.match(settings.text, /Instagram connection/);
  assert.match(settings.text, /@rajarani_farma_patterns/);
  assert.equal((settings.text.match(/action="\/social-media\/instagram\/connect"/g) || []).length, 4);
  for (const who of ['bansi', 'dhara', 'viewer']) {
    const c = await as(U[who]);
    assert.doesNotMatch((await c.get('/social-media/settings')).text, /instagram\/connect/, `${who} sees no token form`);
    assert.equal((await c.post('/social-media/instagram/connect', { _csrf: c.token, pageId: 'product', token: 'x'.repeat(40) })).status, 403);
    assert.equal((await c.post('/social-media/instagram/refresh', { _csrf: c.token })).status, 403);
  }
  // A malformed token is refused before any network call; the error is shown, nothing stored.
  await admin.post('/social-media/instagram/connect', { _csrf: admin.token, pageId: 'product', token: 'short' });
  assert.match((await flashOf(admin, '/social-media/settings')).text, /does not look like an Instagram access token/);
  assert.equal(fs.existsSync(path.join(TMP, 'ig-tokens.json')), false);
  assert.equal(studio().instagram.status.product.connected, false);
});

test('admins get a token-expiry popup and banner on every page; others never do', async () => {
  // Simulate a connected page whose token expires in 3 days (no network involved).
  fs.writeFileSync(path.join(TMP, 'ig-tokens.json'), JSON.stringify({ product: { token: 'IGAA' + 'k'.repeat(60), savedAt: new Date().toISOString(), refreshedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3 * 86400000 - 3600000).toISOString() } }));
  const db = readDb();
  db.socialStudio.instagram.status.product = { connected: true, username: 'rajarani_product', lastFetchAt: new Date().toISOString() };
  db.socialStudio.instagram.snapshots.product = [{ date: new Date().toISOString().slice(0, 10), followers: 1000, at: new Date().toISOString(), source: 'api' }];
  fs.writeFileSync(DB, JSON.stringify(db, null, 2));

  const admin = await as(U.admin);
  for (const p of ['/admin/dashboard', '/admin/tasks', '/social-media']) {
    const html = (await admin.get(p)).text;
    assert.match(html, /id="igReminderModal"/, `popup on ${p}`);
    assert.match(html, /@rajarani_product: the access token expires in 3 days/);
    assert.match(html, /class="ig-bell-count">1</);
    assert.doesNotMatch(html, /IGAA/, 'token never rendered');
  }
  assert.match((await admin.get('/admin/dashboard')).text, /Renew tokens now/);
  // "Remind me tomorrow" hides the popup for today but keeps the banner.
  const dismissed = await admin.post('/social-media/instagram/dismiss-reminder', { _csrf: admin.token, returnTo: '/admin/tasks' });
  assert.equal(dismissed.location, '/admin/tasks');
  const after = (await admin.get('/admin/dashboard')).text;
  assert.doesNotMatch(after, /id="igReminderModal"/);
  assert.match(after, /Instagram access token reminder:/);
  assert.equal((await admin.post('/social-media/instagram/dismiss-reminder', { _csrf: admin.token, returnTo: 'https://evil.example.com' })).location, '/admin/dashboard');

  for (const who of ['bansi', 'dhara', 'viewer']) {
    const c = await as(U[who]);
    const home = (await c.get(who === 'viewer' ? '/viewer/dashboard' : '/employee/dashboard')).text;
    assert.doesNotMatch(home, /igReminderModal|Instagram access token reminder/, `${who} sees no reminder`);
    assert.equal((await c.post('/social-media/instagram/renew', { _csrf: c.token })).status, 403);
    assert.equal((await c.post('/social-media/instagram/dismiss-reminder', { _csrf: c.token })).status, 403);
  }
  // Fixed (token renewed far ahead) → reminder disappears everywhere.
  fs.writeFileSync(path.join(TMP, 'ig-tokens.json'), JSON.stringify({ product: { token: 'IGAA' + 'k'.repeat(60), savedAt: new Date().toISOString(), refreshedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 55 * 86400000).toISOString() } }));
  const fine = (await admin.get('/admin/dashboard')).text;
  assert.doesNotMatch(fine, /Instagram access token reminder|ig-bell-count/);
});

test('weekly publishing schedules: per page, persisted, history kept, admin-only, existing reels untouched', async () => {
  const admin = await as(U.admin);
  // A reel scheduled BEFORE the recurring schedule changes.
  const made = await admin.post('/social-media/reels', { _csrf: admin.token, title: 'Pre-scheduled reel', pageId: 'product', priority: 'Medium', shootAt: localInput(2 * HOUR), hasPublishAt: '1', publishAt: localInput(100 * HOUR) });
  const preId = Number(made.location.split('/').pop());
  const pre = JSON.parse(JSON.stringify(reel(preId)));

  const productForm = { _csrf: admin.token, mon_enabled: 'on', mon_slots: ['13:00', '18:30'], tue_enabled: 'on', tue_slots: '14:00', wed_enabled: 'on', wed_slots: '12:00', fri_enabled: 'on', fri_slots: '17:00', sat_enabled: 'on', sat_slots: '11:00', thu_slots: '' };
  assert.equal((await admin.post('/social-media/settings/schedule/product', productForm)).status, 303);
  await admin.post('/social-media/settings/schedule/stencil', { _csrf: admin.token, sun_enabled: 'on', sun_slots: '10:15' });
  let sch = studio().settings.publishingSchedule;
  assert.deepEqual(sch.product.mon, { enabled: true, slots: ['13:00', '18:30'] });
  assert.deepEqual(sch.product.thu, { enabled: false, slots: [] });
  assert.deepEqual(sch.stencil.sun, { enabled: true, slots: ['10:15'] });
  assert.deepEqual(sch.farma.mon, { enabled: false, slots: [] }, 'other pages untouched');

  // Changing Product's Monday slot does not touch Stencil or any scheduled reel.
  await admin.post('/social-media/settings/schedule/product', { ...productForm, mon_slots: ['15:00'] });
  sch = studio().settings.publishingSchedule;
  assert.deepEqual(sch.product.mon.slots, ['15:00']);
  assert.deepEqual(sch.stencil.sun, { enabled: true, slots: ['10:15'] });
  const after = reel(preId);
  assert.equal(after.publishAt, pre.publishAt, 'already-scheduled reel keeps its time');
  assert.equal(after.editingDeadline, pre.editingDeadline);
  assert.equal(after.deadlineChanges.length, pre.deadlineChanges.length);
  const hist = studio().scheduleHistory.filter((h) => h.pageId === 'product');
  assert.equal(hist.length, 2);
  assert.deepEqual([hist[1].before.mon.slots, hist[1].after.mon.slots, hist[1].byName], [['13:00', '18:30'], ['15:00'], 'Test Admin']);

  // Invalid input is refused and nothing changes.
  const snapshot = JSON.stringify(studio().settings.publishingSchedule);
  await admin.post('/social-media/settings/schedule/product', { _csrf: admin.token, mon_enabled: 'on', mon_slots: '25:61' });
  assert.match((await flashOf(admin, '/social-media/settings')).text, /not a valid time\. Use the time picker \(HH:mm\)\. Nothing was saved/);
  assert.equal(JSON.stringify(studio().settings.publishingSchedule), snapshot);
  assert.equal((await admin.post('/social-media/settings/schedule/instagram', { _csrf: admin.token })).status, 404);

  // Persisted across logout/login, shown in friendly format.
  await admin.post('/logout', {});
  const again = await as(U.admin);
  const settings = (await again.get('/social-media/settings')).text;
  assert.match(settings, /3:00 PM/);
  assert.match(settings, /10:15 AM/);
  assert.match(settings, /id="schedule-butterpaper"/);

  // Suggestions use the saved schedule; a page without one asks for configuration.
  const form = (await again.get('/social-media/reels/new?page=stencil')).text;
  assert.match(form, /Suggested from the Stencil weekly schedule \(first slot that leaves 24 h for editing after the shoot\): <b>Sun \d+ \w+, 10:15 AM<\/b>/);
  const shootVal = form.match(/name="shootAt" required value="([^"]+)"/)[1];
  const pubVal = form.match(/name="publishAt" value="([^"]+)"/)[1];
  assert.ok(new Date(pubVal) - new Date(shootVal) >= 24 * HOUR, 'suggested slot leaves 24 h for editing after the shoot');
  assert.match(form, /name="hasPublishAt" value="1" data-toggle-field="pub-wrap" checked/);
  assert.match((await again.get('/social-media/reels/new?page=butterpaper')).text, /No publishing schedule is configured for Butterpaper/);

  // Nobody but the admin can change schedules.
  for (const who of ['bansi', 'krutik', 'dhara', 'ashmita', 'viewer']) {
    const c = await as(U[who]);
    assert.equal((await c.post('/social-media/settings/schedule/product', { _csrf: c.token, mon_enabled: 'on', mon_slots: '09:00' })).status, 403, who);
    assert.doesNotMatch((await c.get('/social-media/settings')).text, /data-add-slot/, `${who} has no schedule editor`);
  }
  assert.equal(JSON.stringify(studio().settings.publishingSchedule), snapshot);
});

test('24-hour editing deadline over HTTP: saved, shown, recalculated with history, completion time not forgeable', async () => {
  const admin = await as(U.admin);
  const bansi = await as(U.bansi);
  const krutik = await as(U.krutik);
  const made = await admin.post('/social-media/reels', { _csrf: admin.token, title: 'Deadline reel', pageId: 'product', priority: 'High', shootAt: localInput(-3 * HOUR), hasPublishAt: '1', publishAt: localInput(72 * HOUR) });
  const id = Number(made.location.split('/').pop());
  let r = reel(id);
  assert.equal(Date.parse(r.publishAt) - Date.parse(r.editingDeadline), 24 * HOUR);
  await bansi.post(`/social-media/reels/${id}/claim-shoot`, { _csrf: bansi.token });
  await bansi.post(`/social-media/reels/${id}/complete-shoot`, { _csrf: bansi.token, rawSubmitted: 'on' });
  await krutik.post(`/social-media/reels/${id}/claim-edit`, { _csrf: krutik.token });

  // Moved to 10 h from now → deadline already passed: warning, status stays "Editing".
  const moved = await admin.post(`/social-media/reels/${id}/reschedule`, { _csrf: admin.token, publishAt: localInput(10 * HOUR), reason: 'Launch moved up' });
  assert.equal(moved.status, 303);
  assert.match((await flashOf(admin, `/social-media/reels/${id}`)).text, /Warning: the editing deadline .* has already passed/);
  r = reel(id);
  assert.equal(Date.parse(r.publishAt) - Date.parse(r.editingDeadline), 24 * HOUR);
  assert.equal(r.editing.status, 'Editing');
  assert.deepEqual(r.deadlineChanges.slice(-2).map((c) => [c.field, c.reason]), [['publishAt', 'Launch moved up'], ['editingDeadline', 'Launch moved up']]);
  for (const p of [`/social-media/reels/${id}`, '/social-media/editing', '/social-media/editing?view=list', '/social-media/tasks?type=Editing']) {
    const html = (await admin.get(p)).text;
    assert.match(html, /Editing Overdue/, `overdue warning on ${p}`);
  }
  assert.match((await admin.get(`/social-media/calendar?view=day&date=${localInput(10 * HOUR).slice(0, 10)}`)).text, /Editing Overdue/);

  // Forged completion fields are ignored: server time, server user, server on-time result.
  await krutik.post(`/social-media/reels/${id}/complete-edit`, { _csrf: krutik.token, notes: 'done', at: '2020-01-01T00:00', completedAt: '2020-01-01T00:00', onTime: 'true', by: String(U.bansi.id) });
  r = reel(id);
  assert.equal(r.editing.completion.by, U.krutik.id);
  assert.equal(r.editing.completion.onTime, false, 'late: completed after the 24-hour deadline');
  assert.ok(Math.abs(Date.parse(r.editing.completion.at) - Date.now()) < 10000);
  assert.equal(r.publishing.status, 'Ready to Publish');
  // Bansi (view of Publishing Queue) sees the publishing time with the deadline result.
  assert.match((await bansi.get('/social-media/publishing')).text, /Deadline reel/);
  // Dhara cannot reschedule even directly.
  const dhara = await as(U.dhara);
  assert.equal((await dhara.post(`/social-media/reels/${id}/reschedule`, { _csrf: dhara.token, publishAt: localInput(90 * HOUR), reason: 'x' })).status, 403);
});

test('a server whose host clock is UTC still reads form times in India time; publishing "now" is accepted', async () => {
  // The test server is started with TZ=UTC (like most cloud hosts); server.js pins Asia/Kolkata.
  const admin = await as(U.admin);
  const bansi = await as(U.bansi);
  const krutik = await as(U.krutik);
  const made = await admin.post('/social-media/reels', { _csrf: admin.token, title: 'Timezone reel', pageId: 'product', priority: 'Medium', shootAt: '2026-11-20T11:00', hasPublishAt: '1', publishAt: '2026-11-25T18:00' });
  const id = Number(made.location.split('/').pop());
  assert.equal(reel(id).publishAt, '2026-11-25T12:30:00.000Z', '6:00 PM IST, not 6:00 PM UTC');
  assert.equal(reel(id).editingDeadline, '2026-11-24T12:30:00.000Z');
  assert.match((await admin.get(`/social-media/reels/${id}?tab=details`)).text, /25 Nov, 6:00 PM/, 'shown back in India time');
  // Publish modal value = current India time → accepted (this was rejected as "in the future" on a UTC host).
  await bansi.post(`/social-media/reels/${id}/claim-shoot`, { _csrf: bansi.token });
  await bansi.post(`/social-media/reels/${id}/complete-shoot`, { _csrf: bansi.token, rawSubmitted: 'on' });
  await krutik.post(`/social-media/reels/${id}/claim-edit`, { _csrf: krutik.token });
  await krutik.post(`/social-media/reels/${id}/complete-edit`, { _csrf: krutik.token });
  await bansi.post(`/social-media/reels/${id}/publish`, { _csrf: bansi.token, postUrl: 'https://www.instagram.com/reel/TzTest1/', publishedAt: localInput(0) });
  assert.equal(reel(id).publishing.status, 'Published', 'current India time accepted');
  assert.ok(Math.abs(Date.parse(reel(id).publishing.completion.at) - Date.now()) < 2 * 60000);
  // A genuinely future time is refused with a message that shows both times.
  const made2 = await admin.post('/social-media/reels', { _csrf: admin.token, title: 'Future reel', pageId: 'product', priority: 'Medium', shootAt: localInput(-5 * HOUR) });
  const id2 = Number(made2.location.split('/').pop());
  await bansi.post(`/social-media/reels/${id2}/claim-shoot`, { _csrf: bansi.token });
  await bansi.post(`/social-media/reels/${id2}/complete-shoot`, { _csrf: bansi.token, rawSubmitted: 'on' });
  await krutik.post(`/social-media/reels/${id2}/claim-edit`, { _csrf: krutik.token });
  await krutik.post(`/social-media/reels/${id2}/complete-edit`, { _csrf: krutik.token });
  await bansi.post(`/social-media/reels/${id2}/publish`, { _csrf: bansi.token, postUrl: 'https://www.instagram.com/reel/TzTest2/', publishedAt: localInput(3 * HOUR), returnTo: '/social-media' });
  assert.match((await flashOf(bansi, '/social-media')).text, /is later than the current time .* mark it as published only after it is live/);
  assert.notEqual(reel(id2).publishing.status, 'Published');
  // The publish modal carries the business time zone for its "now" value.
  assert.match((await bansi.get('/social-media/publishing')).text, /name="publishedAt" required data-now data-tz="Asia\/Kolkata"/);
});

test('admin can let chosen team members create reels for their own pages', async () => {
  const admin = await as(U.admin);
  const bansi = await as(U.bansi);
  const krutik = await as(U.krutik);
  const dhara = await as(U.dhara);
  const reelBody = (c, pageId) => ({ _csrf: c.token, title: `Member reel ${pageId}`, pageId, priority: 'Medium', shootAt: localInput(5 * HOUR) });
  assert.equal((await bansi.get('/social-media/reels/new')).status, 403, 'not allowed yet');
  assert.equal((await bansi.post('/social-media/reels', reelBody(bansi, 'product'))).status, 403);
  assert.doesNotMatch((await bansi.get('/social-media')).text, /\+ Create reel/);

  // Admin turns it on for Bansi (and tries Dhara, who is view-only).
  assert.equal((await bansi.post('/social-media/settings/members', { _csrf: bansi.token, members_form: '1', create_bansi: 'on' })).status, 403, 'members cannot grant it');
  await admin.post('/social-media/settings/members', { _csrf: admin.token, members_form: '1', create_bansi: 'on', create_dhara: 'on' });
  const m = Object.fromEntries(studio().members.map((x) => [x.key, x.canCreate]));
  assert.deepEqual([m.bansi, m.dhara, m.krutik], [true, false, false]);
  assert.match((await admin.get('/social-media/settings')).text, /name="create_bansi" value="on" checked/);

  const form = await bansi.get('/social-media/reels/new?page=stencil');
  assert.equal(form.status, 200);
  const options = [...form.text.matchAll(/<option value="(product|farma|stencil|butterpaper)"/g)].map((x) => x[1]);
  assert.deepEqual(options, ['product', 'farma'], 'only her own pages');
  assert.match((await bansi.get('/social-media')).text, /\+ Create reel/);
  const created = await bansi.post('/social-media/reels', reelBody(bansi, 'product'));
  assert.equal(created.status, 303);
  const id = Number(created.location.split('/').pop());
  assert.equal(reel(id).createdBy, U.bansi.id);
  assert.equal(reel(id).shootOwner, null);
  const blocked = await bansi.post('/social-media/reels', reelBody(bansi, 'stencil'));
  assert.equal(blocked.status, 403);
  assert.match(blocked.text, /only for your own pages \(Product, Farma Pattern\)/);
  assert.equal((await bansi.get(`/social-media/reels/${id}/edit`)).status, 403, 'editing stays admin-only');
  assert.equal((await krutik.get('/social-media/reels/new')).status, 403, 'Krutik was not allowed');
  assert.equal((await dhara.post('/social-media/reels', reelBody(dhara, 'stencil'))).status, 403);

  // Turning it off removes it again.
  await admin.post('/social-media/settings/members', { _csrf: admin.token, members_form: '1' });
  assert.equal(studio().members.find((x) => x.key === 'bansi').canCreate, false);
  assert.equal((await bansi.get('/social-media/reels/new')).status, 403);
});

test('admin can bulk delete and restore reels; nobody else can', async () => {
  const admin = await as(U.admin);
  const made = [];
  for (const t of ['Bulk A', 'Bulk B', 'Bulk C']) {
    const r = await admin.post('/social-media/reels', { _csrf: admin.token, title: t, pageId: 'farma', priority: 'Low', shootAt: localInput(4 * HOUR) });
    made.push(Number(r.location.split('/').pop()));
  }
  const page = await admin.get('/social-media/manage-reels?q=Bulk');
  assert.equal(page.status, 200);
  for (const id of made) assert.match(page.text, new RegExp(`name="ids" value="${id}"`));
  assert.match((await admin.get('/social-media/tasks')).text, /href="\/social-media\/manage-reels"/);

  // Other roles: no page, no bulk action (even with "Can create reels").
  await admin.post('/social-media/settings/members', { _csrf: admin.token, members_form: '1', create_bansi: 'on' });
  for (const who of ['bansi', 'krutik', 'dhara', 'viewer']) {
    const c = await as(U[who]);
    assert.equal((await c.get('/social-media/manage-reels')).status, 403, who);
    assert.equal((await c.post('/social-media/manage-reels/delete', { _csrf: c.token, ids: made.map(String) })).status, 403, who);
    assert.doesNotMatch((await c.get('/social-media/tasks')).text, /manage-reels/);
  }
  await admin.post('/social-media/settings/members', { _csrf: admin.token, members_form: '1' });
  assert.ok(made.every((id) => !reel(id).deletedAt), 'nothing deleted by unauthorised requests');

  // Delete two at once (plus a bogus id); they disappear from the Studio but stay in the database.
  const del = await admin.post('/social-media/manage-reels/delete', { _csrf: admin.token, ids: [String(made[0]), String(made[1]), '999999', 'abc'], returnTo: '/social-media/manage-reels?q=Bulk' });
  assert.equal(del.status, 303);
  assert.equal(del.location, '/social-media/manage-reels?q=Bulk');
  assert.match((await flashOf(admin, '/social-media/manage-reels')).text, /2 reel\(s\) deleted\. 1 skipped/);
  assert.ok(reel(made[0]).deletedAt && reel(made[1]).deletedAt && !reel(made[2]).deletedAt);
  assert.ok(reel(made[0]).activity.some((a) => a.kind === 'delete'));
  const tasks = (await admin.get('/social-media/tasks?q=Bulk')).text;
  assert.doesNotMatch(tasks, /Bulk A|Bulk B/);
  assert.match(tasks, /Bulk C/);
  assert.equal((await admin.get(`/social-media/reels/${made[0]}`)).status, 404);
  assert.match((await admin.get('/social-media/manage-reels?show=deleted&q=Bulk')).text, /Bulk A[\s\S]*Deleted/);

  // Restore one.
  await admin.post('/social-media/manage-reels/restore', { _csrf: admin.token, ids: String(made[0]) });
  assert.equal(reel(made[0]).deletedAt, null);
  assert.ok(reel(made[0]).activity.some((a) => a.text === 'Reel restored'));
  assert.equal((await admin.get(`/social-media/reels/${made[0]}`)).status, 200);
  // Empty selection and unknown mode are handled.
  await admin.post('/social-media/manage-reels/delete', { _csrf: admin.token });
  assert.match((await flashOf(admin, '/social-media/manage-reels')).text, /Tick at least one reel/);
  assert.equal((await admin.post('/social-media/manage-reels/purge', { _csrf: admin.token, ids: String(made[2]) })).status, 404);
  assert.equal((await admin.post('/social-media/manage-reels/delete', { ids: String(made[2]) })).status, 403, 'CSRF still required');
});

test('Studio access switch hides the Studio from everyone but admins; the Content Sheet stays visible', async () => {
  const admin = await as(U.admin);
  await admin.post('/social-media/settings/access', { _csrf: admin.token }); // unchecked → admins only
  assert.equal(studio().settings.teamAccess, false);
  for (const who of ['bansi', 'dhara', 'viewer']) {
    const c = new Client();
    await c.login(U[who]);
    const home = (await c.get(who === 'viewer' ? '/viewer/dashboard' : '/employee/dashboard')).text;
    assert.doesNotMatch(home, /href="\/social-media"/, who + ': no Studio link');
    assert.match(home, /href="\/content-sheet"/, who + ': Content Sheet link');
    assert.equal((await c.get('/social-media')).status, 403, who);
    assert.equal((await c.get('/content-sheet')).status, 200, who);
  }
  const other = new Client();
  await other.login(U.other);
  assert.doesNotMatch((await other.get('/employee/dashboard')).text, /href="\/content-sheet"/);
  assert.equal((await other.get('/content-sheet')).status, 403);
  assert.equal((await admin.get('/social-media')).status, 200);
  const adminHome = (await admin.get('/admin/dashboard')).text;
  assert.match(adminHome, /href="\/social-media"/);
  assert.match(adminHome, /href="\/content-sheet"/);
  await admin.post('/social-media/settings/access', { _csrf: admin.token, teamAccess: 'on' });
  assert.equal(studio().settings.teamAccess, true);
  assert.equal((await (await as(U.bansi)).get('/social-media')).status, 200);
});

test('Content Sheet Save: one button saves every changed row; a refused row saves nothing and keeps what was typed', async () => {
  const admin = await as(U.admin);
  const dhara = await as(U.dhara);
  const base = { _csrf: admin.token, pageId: 'farma', month: '2026-12' };
  const farma = () => studio().contentSheet.rows.filter((r) => r.pageId === 'farma' && r.publishDate.startsWith('2026-12')).sort((a, b) => a.id - b.id);
  const before = studio().contentSheet.rows.length;
  // The page has one Save at the top, no per-row Save, and cells named by row.
  const empty = (await admin.get('/content-sheet?page=farma&month=2026-12')).text;
  assert.equal((empty.match(/>Save<\/button>/g) || []).length, 1);
  assert.match(empty, /id="sheet-save"[^]*name="d2026-12-05\.name" form="sheet-save"/);
  // Two empty days filled in, one touched but blank: two rows, nothing for the blank one.
  const r1 = await admin.post('/content-sheet/save', { ...base, 'd2026-12-05.name': 'First', 'd2026-12-05.shootStatus': 'Done', 'd2026-12-06.name': 'Second', 'd2026-12-07.name': '   ' });
  assert.equal(r1.status, 303);
  assert.deepEqual(farma().map((r) => [r.publishDate, r.name, r.shootStatus]), [['2026-12-05', 'First', 'Done'], ['2026-12-06', 'Second', '']]);
  assert.equal(studio().contentSheet.rows.length, before + 2);
  assert.match((await flashOf(admin, '/content-sheet?page=farma&month=2026-12')).text, /2 rows saved/);
  const [a, b] = farma();
  assert.equal(a.edits.shootStatus.by, U.admin.id, 'who wrote the cell is still recorded');
  // A field that is not sent keeps its saved value (an old open tab must not overwrite a colleague's edit).
  await admin.post('/content-sheet/save', { ...base, [`r${a.id}.editingStatus`]: 'Done', [`r${b.id}.note`]: 'hello' });
  assert.deepEqual([farma()[0].name, farma()[0].shootStatus, farma()[0].editingStatus, farma()[1].note], ['First', 'Done', 'Done', 'hello']);
  // Nothing changed: no write, no new timestamp.
  const stamp = farma()[0].updatedAt;
  await admin.post('/content-sheet/save', { ...base, [`r${a.id}.name`]: 'First' });
  assert.equal(farma()[0].updatedAt, stamp);
  assert.match((await flashOf(admin, '/content-sheet?page=farma&month=2026-12')).text, /No changes to save/);
  // One bad row: nothing is saved, the row is marked and everything typed is still on the page.
  const bad = await admin.post('/content-sheet/save', { ...base, [`r${a.id}.name`]: 'Renamed', [`r${b.id}.publishStatus`]: 'Published', 'd2026-12-08.name': 'Third <b>' });
  assert.equal(bad.status, 422);
  assert.match(bad.text, /Nothing was saved/);
  assert.match(bad.text, /6 Dec: Add the published post link/);
  assert.match(bad.text, /sm-sheet-err" data-draft/);
  assert.match(bad.text, /value="Renamed"/);
  assert.match(bad.text, /value="Third &lt;b&gt;"/);
  assert.match(bad.text, new RegExp(`name="r${b.id}\\.publishStatus"[^]*?<option selected>Published</option>`));
  assert.deepEqual(farma().map((r) => r.name), ['First', 'Second']);
  // Fixing it saves all of it; Published + link locks as before, and later saves cannot unlock it.
  const link = 'https://www.instagram.com/reel/SAVEALL/';
  await admin.post('/content-sheet/save', { ...base, [`r${a.id}.name`]: 'Renamed', [`r${b.id}.publishStatus`]: 'Published', [`r${b.id}.link`]: link, 'd2026-12-08.name': 'Third' });
  assert.deepEqual(farma().map((r) => r.name), ['Renamed', 'Second', 'Third']);
  assert.ok(farma()[1].lockedAt);
  const lockedStamp = farma()[1].updatedAt;
  await admin.post('/content-sheet/save', { ...base, [`r${b.id}.publishStatus`]: 'Pending', [`r${b.id}.link`]: 'https://example.com/x', [`r${b.id}.name`]: 'Second v2', [`r${b.id}.note`]: 'x', [`r${b.id}.shootStatus`]: 'Done' });
  assert.deepEqual([farma()[1].name, farma()[1].publishStatus, farma()[1].link, farma()[1].note, farma()[1].shootStatus, farma()[1].updatedAt], ['Second', 'Published', link, 'hello', '', lockedStamp]);
  assert.match((await flashOf(admin, '/content-sheet?page=farma&month=2026-12')).text, /Nothing saved\. Published rows are locked/);
  // On the page the locked row has no cells to type in, only its values; admins still get delete.
  const lockedPage = (await admin.get('/content-sheet?page=farma&month=2026-12')).text;
  assert.doesNotMatch(lockedPage, new RegExp(`name="r${b.id}\\.`));
  assert.match(lockedPage, new RegExp(`id="row-${b.id}" class="[^"]*"  title="Published and locked">[^]*?<b>Second</b>[^]*?Locked[^]*?aria-label="Delete row"`));
  // + Add row saves what is typed and adds the line; without a date it is refused and nothing is lost.
  const noDate = await admin.post('/content-sheet/save', { ...base, addRow: '1', addDate: '', [`r${a.id}.note`]: 'kept' });
  assert.equal(noDate.status, 422);
  assert.match(noDate.text, /To add a row, pick its date first/);
  assert.match(noDate.text, /value="kept"/);
  await admin.post('/content-sheet/save', { ...base, addRow: '1', addDate: '2026-12-05', [`r${a.id}.note`]: 'kept' });
  assert.deepEqual(farma().filter((r) => r.publishDate === '2026-12-05').map((r) => [r.name, r.note]), [['Renamed', 'kept'], ['New post', '']]);
  // A row someone else deleted is reported once; the retry from the redrawn page saves the rest.
  const gone = await admin.post('/content-sheet/save', { ...base, 'r999999.name': 'x', [`r${a.id}.note`]: 'still here' });
  assert.equal(gone.status, 422);
  assert.match(gone.text, /deleted by someone else/);
  // Bad input: unknown page / month / status / field names are ignored or refused, never stored.
  assert.equal((await admin.post('/content-sheet/save', { ...base, pageId: 'nope', 'd2026-12-09.name': 'x' })).status, 303);
  assert.equal((await admin.post('/content-sheet/save', { ...base, month: 'x', 'd2026-12-09.name': 'x' })).status, 303);
  await admin.post('/content-sheet/save', { ...base, 'd2026-12-09.name': 'Safe', 'd2026-12-09.shootStatus': 'Hacked', 'd2026-12-09.pageId': 'product', 'd2026-12-09.createdBy': '1', '__proto__.name': 'x' });
  const safe = farma().find((r) => r.name === 'Safe');
  assert.deepEqual([safe.pageId, safe.shootStatus, safe.createdBy], ['farma', '', U.admin.id]);
  // After Save you land on the latest row saved; a row moved to another month says where it went.
  const land = await admin.post('/content-sheet/save', { ...base, 'd2026-12-20.name': 'Land here', [`r${a.id}.note`]: 'x' });
  assert.match(land.location, new RegExp(`page=farma&month=2026-12#row-${farma().find((r) => r.name === 'Land here').id}$`));
  const leaving = farma().find((r) => r.name === 'Land here');
  await admin.post('/content-sheet/save', { ...base, [`r${leaving.id}.publishDate`]: '2027-01-15' });
  assert.match((await flashOf(admin, '/content-sheet?page=farma&month=2026-12')).text, /&#34;Land here&#34; moved to 15 Jan 2027/);
  await admin.post('/content-sheet/' + leaving.id, { _csrf: admin.token, remove: '1' });
  // An impossible date is refused, on Save and on the single-row route: 31 Feb would never show on any day.
  const count31 = studio().contentSheet.rows.length;
  assert.equal((await admin.post('/content-sheet/save', { ...base, month: '2027-02', 'd2027-02-31.name': 'Ghost' })).status, 422);
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'farma', publishDate: '2027-02-31', name: 'Ghost' });
  assert.equal(studio().contentSheet.rows.length, count31);
  // A refused Save keeps the typing even if a colleague filled that day in the meantime.
  await admin.post('/content-sheet/save', { ...base, 'd2026-12-21.name': 'Colleague' });
  const clash = await admin.post('/content-sheet/save', { ...base, 'd2026-12-21.name': 'Mine', 'd2026-12-21.publishStatus': 'Published' });
  assert.equal(clash.status, 422);
  assert.match(clash.text, /value="Colleague"/);
  assert.match(clash.text, /value="Mine"/);
  // A row with only a date is an empty line, not a post: not on the calendar, not in the TV board counts.
  const counted = (await admin.get('/content-sheet?view=board&month=2026-12')).text.match(/<b>Everyone<\/b><span>(\d+)<\/span>/)[1];
  const emptied = farma().find((r) => r.name === 'Colleague');
  await admin.post('/content-sheet/save', { ...base, [`r${emptied.id}.name`]: '' });
  assert.equal(farma().find((r) => r.id === emptied.id).name, '', 'the line itself stays on the sheet');
  const after = (await admin.get('/content-sheet?view=board&month=2026-12')).text;
  assert.equal(after.match(/<b>Everyone<\/b><span>(\d+)<\/span>/)[1], String(Number(counted) - 1));
  assert.doesNotMatch(after, new RegExp(`data-sm-open="sc-row-${emptied.id}"`));
  assert.doesNotMatch((await admin.get('/content-sheet?view=calendar&month=2026-12')).text, /<b>Untitled<\/b>/);
  // A mistyped year (0026) would store a row no screen can reach: refused, on dates and in the month address.
  const countYear = studio().contentSheet.rows.length;
  assert.equal((await admin.post('/content-sheet/save', { ...base, 'd2026-12-22.name': 'Old', 'd2026-12-22.shootDate': '0026-12-01' })).status, 422);
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'farma', publishDate: '0026-12-22', name: 'Old' });
  assert.equal(studio().contentSheet.rows.length, countYear);
  // Save, browser Back, Save again sends the same empty-day cells twice: only one row comes of it.
  const again = { ...base, 'd2026-12-23.name': 'Once', 'd2026-12-23.note': 'same' };
  await admin.post('/content-sheet/save', again);
  await admin.post('/content-sheet/save', again);
  assert.equal(farma().filter((r) => r.name === 'Once').length, 1);
  // The address of a refused Save is safe to open again.
  const reopened = await admin.get('/content-sheet/save');
  assert.equal(reopened.status, 302);
  assert.equal(reopened.location, '/content-sheet');
  // The TV Board link follows the calendar: this month's link has no month in it, so a wall TV moves on by itself.
  for (const p of ['/content-sheet?page=farma', '/content-sheet?view=calendar']) {
    assert.match((await admin.get(p)).text, /href="\/content-sheet\?view=board">TV Board/, p);
  }
  assert.match((await admin.get('/content-sheet?page=farma&month=2099-01')).text, /view=board&amp;month=2099-01">TV Board/); // a month that is never the current one
  assert.match((await admin.get('/content-sheet?view=board&month=2099-01')).text, new RegExp('<a href="/content-sheet\\?view=board">Today</a>'));
  // TV board: the followers slide lists all four pages, with no number for a page that is not connected.
  const slide = (await admin.get('/content-sheet?view=board')).text.split('data-tv-ig')[1];
  assert.equal(slide.match(/sm-tv-ig-card/g).length, 4);
  assert.equal(slide.match(/href="#lg-ig"\/><\/svg><span>Instagram<\/span>/g).length, 4, 'every card names Instagram with its logo');
  assert.equal(slide.match(/href="#lg-yt"\/><\/svg><span>YouTube<\/span>.*?<strong>—<\/strong><p>YouTube not connected<\/p>/g).length, 4, 'no YouTube key in the tests');
  // TV board: calendar 15s, followers 15s, orders 30s. The dashboard's placeholder numbers never reach the TV.
  assert.match(slide, /data-tv-secs="30" data-tv-orders/);
  assert.equal((await admin.get('/content-sheet/orders.json')).status, 503, 'placeholder numbers are refused');
  await new Promise((r) => setTimeout(r, 20)); // past the (shortened) wait after a failure
  const orders = await admin.get('/content-sheet/orders.json');
  assert.deepEqual(JSON.parse(orders.text), { total: 64, active: 56, cancelled: 5, unfulfilled: 12, instagram: 2 });
  // Settings: the YouTube key form is there for an admin, and a malformed key is refused without being saved.
  assert.match((await admin.get('/social-media/settings')).text, /action="\/social-media\/youtube\/connect"/);
  assert.equal((await admin.post('/social-media/youtube/connect', { _csrf: admin.token, key: 'short' })).location, '/social-media/settings#youtube');
  assert.match((await admin.get('/social-media/settings')).text, /does not look like a YouTube API key/);
  // Top Posts: the screen opens for the team with nothing read yet. It is a Studio screen only, not a TV slide.
  const postsPage = await admin.get('/social-media/posts');
  assert.equal(postsPage.status, 200);
  assert.match(postsPage.text, /No posts have been read yet/);
  assert.ok(postsPage.text.includes('href="/social-media/posts"'), 'listed in the Studio menu');
  // A month that does not exist falls back to this month instead of showing a made-up one.
  const badMonth = (await admin.get('/social-media/posts?month=9999-99')).text;
  assert.equal(badMonth.includes('value="9999-99"') || badMonth.includes('10007'), false);
  assert.equal((await admin.get('/content-sheet?view=board')).text.includes('sm-tv-top'), false);
  assert.equal((await admin.post('/social-media/posts/refresh', { _csrf: admin.token })).location, '/social-media/posts');
  // TV board: someone working on two pages is listed once per page, page first, with each page's own counts.
  // The leaderboard is ranked by Editing Done, shown under each name.
  const stencilBase = { _csrf: admin.token, pageId: 'stencil', month: '2026-12' };
  await admin.post('/content-sheet/save', { ...stencilBase, 'd2026-12-24.name': 'Stencil one', 'd2026-12-24.shootStatus': 'Done', 'd2026-12-25.name': 'Stencil two', 'd2026-12-25.shootStatus': 'Done', 'd2026-12-25.editingStatus': 'Done' });
  await admin.post('/content-sheet/save', { ...base, 'd2026-12-26.name': 'Farma only', 'd2026-12-26.shootStatus': 'Done' });
  const twoPages = (await admin.get('/content-sheet?view=board&month=2026-12')).text;
  const listed = twoPages.slice(twoPages.indexOf('sm-bstats')).match(/<span class="sm-tv-who"><small>[^<]+<\/small><b>[^<]+<\/b>/g).map((x) => x.replace(/<[^>]+>/g, ' ').trim().replace(/\s+/g, ' '));
  assert.deepEqual(listed, ['Farma Pattern Test Admin', 'Stencil Test Admin'], 'same person, once per page, in page order');
  assert.match(twoPages, /<small>Stencil<\/small><b>Test Admin<\/b><\/span>\s*<span class="sm-tv-count">2<\/span>/);
  // Both pages have one Editing Done row; the tie goes to Farma, which also has an uploaded post.
  assert.match(twoPages, /sm-podium-item rank-1[^]*?<small class="sm-tv-pagename">Farma Pattern<\/small>\s*<small>Test Admin<\/small>\s*<small class="sm-podium-score"><b>1<\/b> editing done/);
  assert.match(twoPages, /sm-podium-item rank-2[^]*?<small class="sm-tv-pagename">Stencil<\/small>\s*<small>Test Admin<\/small>\s*<small class="sm-podium-score"><b>1<\/b> editing done/);
  assert.equal(twoPages.includes('sm-podium-item rank-3'), false);
  assert.match(twoPages, /st-editing"><b>1<\/b><small>Editing Done/);
  const onePage = (await admin.get('/content-sheet?view=board&month=2026-12&person=' + U.admin.id + '&page=stencil')).text;
  assert.match(onePage, /Stencil one/);
  assert.doesNotMatch(onePage, /Farma only/);
  assert.match(onePage, /sm-tv-page active" href="\/content-sheet\?view=board(&amp;month=2026-12)?&amp;person=\d+&amp;page=stencil"/); // no month in the link while 2026-12 is the current month
  assert.match(onePage, /month=2027-01&amp;person=\d+&amp;page=stencil/, 'next month keeps the choice');
  assert.match(onePage, /view=calendar&month=2026-12&amp;page=stencil" title="Leave the TV board"/, 'Exit keeps the page');
  assert.doesNotMatch(onePage, /No posts for this choice/);
  // A choice with nothing in the month shown says so, with a way back, instead of a blank calendar.
  const nothing = (await admin.get(`/content-sheet?view=board&month=2028-05&page=stencil&person=${U.admin.id}`)).text;
  assert.match(nothing, /No posts for this choice in May 2028\. <a href="\/content-sheet\?view=board&amp;month=2028-05">Show everyone<\/a>/);
  assert.doesNotMatch(onePage, /sm-tv-all active/);
  assert.match(twoPages, /sm-tv-all active/);
  assert.doesNotMatch((await admin.get('/content-sheet?view=board&month=2026-12&page=stencil')).text, /sm-tv-all active/, 'Everyone is only marked when everything is showing');
  // A row on a page that no longer exists (hand-edited data, or a page removed later) must not take the views down.
  const withOldPage = readDb();
  withOldPage.socialStudio.contentSheet.rows.push({ id: 987650, pageId: 'oldpage', publishDate: '2026-12-27', name: 'Old page row', shootStatus: 'Done', edits: { shootStatus: { by: U.admin.id, at: new Date().toISOString() } } });
  fs.writeFileSync(DB, JSON.stringify(withOldPage, null, 2));
  for (const v of ['board', 'calendar']) {
    const oldPageView = await admin.get(`/content-sheet?view=${v}&month=2026-12`);
    assert.equal(oldPageView.status, 200, v);
    assert.doesNotMatch(oldPageView.text, /Old page row/, v);
  }
  const withoutOldPage = readDb();
  withoutOldPage.socialStudio.contentSheet.rows = withoutOldPage.socialStudio.contentSheet.rows.filter((r) => r.id !== 987650);
  fs.writeFileSync(DB, JSON.stringify(withoutOldPage, null, 2));
  for (const r of studio().contentSheet.rows.filter((x) => x.name === 'Stencil one' || x.name === 'Stencil two')) await admin.post('/content-sheet/' + r.id, { _csrf: admin.token, remove: '1' });
  // Sharing stays admin-only however the address is written (Express also routes /access/ and /ACCESS here).
  const sharing = () => JSON.stringify(studio().contentSheet.viewers);
  await admin.post('/content-sheet/access', { _csrf: admin.token, viewers: [String(U.other.id)] });
  const shared = await as(U.other);
  const sharedToken = (await shared.get('/content-sheet')).text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  const allowed = sharing();
  for (const p of ['/content-sheet/access', '/content-sheet/access/', '/content-sheet/ACCESS', '/content-sheet/Access/']) {
    assert.equal((await shared.post(p, { _csrf: sharedToken, viewers: [String(U.bansi.id)] })).status, 403, p);
    assert.equal(sharing(), allowed, p);
  }
  await admin.post('/content-sheet/access', { _csrf: admin.token });
  // Permissions: the Save button is only for people who can edit; a bad token is refused.
  assert.doesNotMatch((await dhara.get('/content-sheet?page=farma&month=2026-12')).text, /id="sheet-save"/);
  assert.equal((await dhara.post('/content-sheet/save', { ...base, _csrf: dhara.token, [`r${a.id}.name`]: 'Hacked' })).status, 403);
  assert.equal((await admin.post('/content-sheet/save', { ...base, _csrf: 'bad', [`r${a.id}.name`]: 'Hacked' })).status, 403);
  assert.equal(farma()[0].name, 'Renamed');
  // Leave no rows behind for the tests that count them.
  for (const r of farma()) await admin.post('/content-sheet/' + r.id, { _csrf: admin.token, remove: '1' });
});

test('Content Sheet: admin adds, edits and deletes rows; published link locks; others only view', async () => {
  const admin = await as(U.admin);
  const bansi = await as(U.bansi); // token taken while the Studio is open, so the 403s below are the admin-only guard
  const dhara = await as(U.dhara);
  await admin.post('/social-media/settings/access', { _csrf: admin.token });
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'product', publishDate: '2026-10-25', name: 'Discount Reel', shootDate: '2026-10-23', materialReady: 'Yes', shootStatus: 'Done', editingStatus: 'In Progress', publishStatus: 'Pending', note: 'Use new offer' });
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'stencil', publishDate: '2026-10-27', note: 'tbd' });
  let rows = studio().contentSheet.rows;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.pageId), ['product', 'stencil']);
  // Who wrote each cell is recorded and shown as initials ("Test Admin" → TA).
  assert.deepEqual(Object.keys(rows[0].edits).sort(), ['editingStatus', 'materialReady', 'name', 'note', 'publishDate', 'publishStatus', 'shootDate', 'shootStatus']);
  assert.equal(rows[0].edits.name.by, U.admin.id);
  const month = await admin.get('/content-sheet?page=product&month=2026-10');
  assert.match(month.text, /class="sm-by" title="Test Admin · [^"]+">TA</);
  // Full month: every October day is on the Product tab; the Stencil row is not.
  assert.match(month.text, /1 Oct Thu/);
  assert.match(month.text, /31 Oct Sat/);
  assert.doesNotMatch(month.text, /value="tbd"/);
  assert.match((await admin.get('/content-sheet?page=stencil&month=2026-10')).text, /value="tbd"/);
  assert.match((await admin.get('/content-sheet?page=product&month=2026-11')).text, /30 Nov Mon/);
  assert.deepEqual([rows[0].name, rows[0].materialReady, rows[0].editingStatus], ['Discount Reel', 'Yes', 'In Progress']);
  // Validation: bad date / empty row / unknown status / bad link / Published without a link.
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'product', publishDate: '25 Oct', name: 'x' });
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'product', publishDate: '2026-10-28' }); // nothing filled in
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'product', name: 'x' }); // no date
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'nope', publishDate: '2026-10-28', name: 'x' });
  await admin.post('/content-sheet', { _csrf: admin.token, pageId: 'product', publishDate: '2026-10-28', name: 'x', link: 'javascript:alert(1)' });
  await admin.post('/content-sheet/' + rows[1].id, { _csrf: admin.token, publishDate: '2026-10-27', name: 'Festival post', shootStatus: 'Hacked' });
  await admin.post('/content-sheet/' + rows[0].id, { _csrf: admin.token, name: 'Discount Reel', publishDate: '2026-10-25', publishStatus: 'Published' });
  assert.match((await admin.get('/content-sheet?page=product&month=2026-10')).text, /Add the published post link/);
  rows = studio().contentSheet.rows;
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[1].name, rows[1].shootStatus], ['Festival post', '']);
  assert.equal(rows[0].publishStatus, 'Pending');
  // Published + link → locked; later saves keep the link and status.
  const link = 'https://www.instagram.com/reel/ABC123/';
  await admin.post('/content-sheet/' + rows[0].id, { _csrf: admin.token, name: 'Discount Reel', publishDate: '2026-10-25', publishStatus: 'Published', link });
  assert.ok(studio().contentSheet.rows[0].lockedAt);
  await admin.post('/content-sheet/' + rows[0].id, { _csrf: admin.token, name: 'Discount Reel v2', publishDate: '2026-10-25', publishStatus: 'Pending', link: 'https://example.com/other' });
  const locked = studio().contentSheet.rows[0];
  assert.deepEqual([locked.name, locked.publishStatus, locked.link], ['Discount Reel', 'Published', link]);
  assert.match((await flashOf(admin, '/content-sheet?page=product&month=2026-10')).text, /published and locked/);
  // Calendar view: all pages by default, coloured by combined status; page filter narrows it.
  const cal = (await admin.get('/content-sheet?view=calendar&month=2026-10')).text;
  assert.match(cal, /class="sm-sc st-published" data-sm-open="sc-row-\d+"><b>Discount Reel</);
  assert.match(cal, /class="sm-sc st-overdue" data-sm-open="sc-row-\d+"><b>Festival post/);
  assert.match(cal, /class="modal-backdrop" id="sc-row-\d+"[^]*Open in sheet/);
  // TV board: a row counts for whoever set its statuses (Test Admin: 1 uploaded); a row with no status yet
  // (Festival post) goes to "No status set yet".
  const board = (await admin.get('/content-sheet?view=board&month=2026-10')).text;
  assert.match(board, /<body class="sm-tv">/);
  assert.equal(board.includes('sm-podium-item rank-1'), false, 'a published row that was never marked Editing Done earns no place');
  assert.match(board, /<small>Product<\/small><b>Test Admin<\/b><\/span>\s*<span class="sm-tv-count">1<\/span>[^]*?st-published"><b>1<\/b><small>Uploaded/);
  assert.match(board, /<b>No status set yet<\/b><span class="sm-tv-count">1<\/span>[^]*?st-overdue"><b>1<\/b><small>Not Completed/);
  assert.match(board, /class="sm-sc st-overdue" data-sm-open/);
  assert.match(board, /<small>Test Admin · @rajarani_product<\/small>/);
  assert.match(board, /<small>Publish Status<\/small>[^<]*<span class="sm-badge tone-green">Published<\/span><em class="sm-sc-by">by Test Admin<\/em>/);
  assert.doesNotMatch((await admin.get('/content-sheet?view=board&month=2026-10&page=product&person=' + U.admin.id)).text, /Festival post/);
  // An old address with just a person, as a TV may still have open, shows everyone instead of a hidden filter.
  const oldAddress = (await admin.get('/content-sheet?view=board&month=2026-10&person=' + U.admin.id)).text;
  assert.match(oldAddress, /Festival post/);
  assert.match(oldAddress, /sm-tv-all active/);
  assert.match((await admin.get('/content-sheet?view=board&month=2026-10&person=none')).text, /Festival post/);
  // Dhara sets a status: the row is hers, but Dhara/Ashmita are never listed on the board.
  await admin.post('/content-sheet/access', { _csrf: admin.token, viewers: [String(U.dhara.id)] });
  await dhara.post('/content-sheet/' + rows[1].id, { _csrf: dhara.token, name: 'Festival post', publishDate: '2026-10-27', shootStatus: 'Done' });
  assert.equal(studio().contentSheet.rows[1].edits.shootStatus.by, U.dhara.id);
  // Dhara is on the Stencil page team, not Product: Product is view-only for her, by every route.
  assert.match((await dhara.get('/content-sheet?page=stencil&month=2026-10')).text, /\+ Add row/);
  assert.match((await dhara.get('/content-sheet')).text, /class="tab-btn active" href="[^"]*page=stencil/, 'opens on her own page');
  assert.doesNotMatch((await dhara.get('/content-sheet?page=product&month=2026-10')).text, /\+ Add row|id="sheet-save"/);
  const productBefore = JSON.stringify(studio().contentSheet.rows[0]);
  assert.equal((await dhara.post('/content-sheet/' + rows[0].id, { _csrf: dhara.token, name: 'Hacked', publishDate: '2026-10-25' })).status, 403);
  assert.equal((await dhara.post('/content-sheet', { _csrf: dhara.token, pageId: 'product', publishDate: '2026-10-26', name: 'Hacked' })).status, 403);
  assert.equal((await dhara.post('/content-sheet/save', { _csrf: dhara.token, pageId: 'product', month: '2026-10', [`r${rows[0].id}.name`]: 'Hacked' })).status, 403);
  // A Product row id sent through her own Stencil page is not changed either.
  await dhara.post('/content-sheet/save', { _csrf: dhara.token, pageId: 'stencil', month: '2026-10', [`r${rows[0].id}.name`]: 'Hacked' });
  assert.equal(JSON.stringify(studio().contentSheet.rows[0]), productBefore);
  const board2 = (await admin.get('/content-sheet?view=board&month=2026-10')).text;
  assert.doesNotMatch(board2, new RegExp('<b>' + U.dhara.name + '</b>|<small>' + U.dhara.name + '</small>'));
  assert.match(board2, /<b>Everyone<\/b><span>2<\/span>/);
  assert.match(board2, /<small>Dhara[^<]*· @rajarani_stencil<\/small>/);
  await admin.post('/content-sheet/access', { _csrf: admin.token });
  assert.doesNotMatch((await admin.get('/content-sheet?view=calendar&month=2026-10&page=product')).text, /Festival post/);
  // Others see it (Studio hidden) but cannot change it.
  const view = await bansi.get('/content-sheet?page=product&month=2026-10');
  assert.equal(view.status, 200);
  assert.match(view.text, /<b>Discount Reel<\/b>/);
  assert.match(view.text, /href="https:\/\/www\.instagram\.com\/reel\/ABC123\/"/);
  assert.doesNotMatch(view.text, /\+ Add row/);
  assert.equal((await bansi.post('/content-sheet', { _csrf: bansi.token, name: 'x' })).status, 403);
  assert.equal((await bansi.post('/content-sheet/' + rows[0].id, { _csrf: bansi.token, remove: '1' })).status, 403);
  // Delete.
  await admin.post('/content-sheet/' + rows[1].id, { _csrf: admin.token, remove: '1' });
  assert.deepEqual(studio().contentSheet.rows.map((r) => r.name), ['Discount Reel']);
  assert.match((await admin.get('/content-sheet?month=2026-10')).text, /<b>Discount Reel<\/b>/);
  // Sharing: a ticked employee can view, add and edit rows (not delete / not re-share), but still not open the Studio.
  const other = new Client();
  await other.login(U.other);
  assert.equal((await other.get('/content-sheet')).status, 403);
  await admin.post('/content-sheet/access', { _csrf: admin.token, viewers: [String(U.other.id), String(U.viewer.id), String(U.admin.id), '99999'] });
  assert.deepEqual(studio().contentSheet.viewers, [U.other.id, U.viewer.id].sort((x, y) => x - y));
  assert.match((await other.get('/employee/dashboard')).text, /href="\/content-sheet"/);
  const shared = await other.get('/content-sheet');
  assert.equal(shared.status, 200);
  assert.match(shared.text, /\+ Add row/);
  assert.doesNotMatch(shared.text, /Who can see this sheet|aria-label="Delete row"/);
  const otherToken = shared.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  await other.post('/content-sheet', { _csrf: otherToken, pageId: 'product', publishDate: '2026-11-02', name: 'Team row', shootStatus: 'Pending' });
  const teamRow = studio().contentSheet.rows.find((r) => r.name === 'Team row');
  assert.equal(teamRow.updatedBy, U.other.id);
  await other.post('/content-sheet/' + teamRow.id, { _csrf: otherToken, publishDate: '2026-11-02', name: 'Team row', shootStatus: 'Done' });
  const edited = studio().contentSheet.rows.find((r) => r.id === teamRow.id);
  assert.equal(edited.shootStatus, 'Done');
  assert.equal(edited.edits.shootStatus.by, U.other.id);
  assert.match((await admin.get('/content-sheet?page=product&month=2026-11')).text, /title="Other Employee · [^"]+">OE</);
  // TV leaderboard: Editing Done is credited to the person who marked it, even after someone else moves the row on.
  await other.post('/content-sheet/' + teamRow.id, { _csrf: otherToken, publishDate: '2026-11-02', name: 'Team row', shootStatus: 'Done', editingStatus: 'Done' });
  await admin.post('/content-sheet/' + teamRow.id, { _csrf: admin.token, publishDate: '2026-11-02', name: 'Team row', shootStatus: 'Done', editingStatus: 'Done', publishStatus: 'Scheduled' });
  assert.equal(studio().contentSheet.rows.find((r) => r.id === teamRow.id).edits.publishStatus.by, U.admin.id);
  const credit = (await admin.get('/content-sheet?view=board&month=2026-11')).text;
  const first = credit.slice(credit.indexOf('sm-podium-item rank-1'), credit.indexOf('sm-podium-item rank-1') + 600);
  assert.ok(first.includes('<small>Other Employee</small>') && first.includes('<b>1</b> editing done'), 'the editor is first, not the person who scheduled it');
  assert.equal(credit.includes('sm-podium-item rank-2'), false);
  assert.ok((await admin.get('/content-sheet?view=board&month=2026-11&page=product&person=' + U.other.id)).text.includes('Team row'), 'choosing the editor shows the row they edited');
  assert.equal((await other.post('/content-sheet/' + teamRow.id, { _csrf: otherToken, remove: '1' })).status, 403);
  assert.equal((await other.post('/content-sheet/access', { _csrf: otherToken, viewers: String(U.bansi.id) })).status, 403);
  assert.equal((await other.get('/social-media')).status, 403);
  // A ticked PMS viewer stays view-only.
  const viewer = new Client();
  await viewer.login(U.viewer);
  assert.doesNotMatch((await viewer.get('/content-sheet')).text, /\+ Add row/);
  assert.equal((await bansi.post('/content-sheet/access', { _csrf: bansi.token, viewers: String(U.bansi.id) })).status, 403);
  await admin.post('/content-sheet/' + teamRow.id, { _csrf: admin.token, remove: '1' });
  await admin.post('/content-sheet/access', { _csrf: admin.token });
  assert.deepEqual(studio().contentSheet.viewers, []);
  assert.equal((await other.get('/content-sheet')).status, 403);
  await admin.post('/social-media/settings/access', { _csrf: admin.token, teamAccess: 'on' });
});

test('every Studio screen renders for each role without server errors', async () => {
  const pages = ['/social-media', '/content-sheet', '/social-media/pages', '/social-media/pages/product?tab=history', '/social-media/pages/stencil?tab=editing', '/social-media/followers?period=90&bucket=week', '/social-media/calendar?view=month&shoots=1', '/social-media/calendar?view=week', '/social-media/calendar?view=day', '/social-media/shoots?tab=completed', '/social-media/shoots?view=calendar', '/social-media/editing', '/social-media/editing?view=list', '/social-media/publishing', '/social-media/publishing?view=calendar', '/social-media/tasks?state=done', '/social-media/tasks?sort=priority&dir=desc', '/social-media/ranking', `/social-media/ranking?breakdown=${U.bansi.id}`, '/social-media/reports?page=product', '/social-media/settings', `/social-media/reels/${reelId}`, `/social-media/reels/${reelId}?tab=details`];
  for (const who of ['admin', 'krutik', 'ashmita', 'viewer']) {
    const c = await as(U[who]);
    for (const p of pages) {
      const r = await c.get(p);
      assert.equal(r.status, 200, `${who} ${p}`);
      assert.doesNotMatch(r.text, /ReferenceError|TypeError|is not defined/, `${who} ${p}`);
    }
  }
  assert.equal(server.stderrText, '', 'no server errors logged');
});

test('Leaderboard: every role opens it from the menu; it lists team members and admins, not viewers', async () => {
  for (const [who, home] of [['admin', '/admin/dashboard'], ['bansi', '/employee/dashboard'], ['viewer', '/viewer/dashboard']]) {
    const c = new Client(); await c.login(U[who]);
    assert.match((await c.get(home)).text, /href="\/leaderboard"/, who + ': menu link');
    const page = await c.get('/leaderboard');
    assert.equal(page.status, 200, who);
    assert.doesNotMatch(page.text, /ReferenceError|TypeError|is not defined/, who);
    assert.match(page.text, /<b>Bansi<\/b>/, who);
    assert.match(page.text, /<b>Test Admin<\/b>/, who);
    assert.doesNotMatch(page.text, /<b>Test Viewer<\/b>/, who);
    assert.equal((page.text.match(/class="tag-count">You</g) || []).length, who === 'viewer' ? 0 : 1, who + ': own row marked');
  }
  assert.equal((await new Client().get('/leaderboard')).location, '/login');
});

test('admin deactivates a user: logged out at once, still listed, and can be activated again', async () => {
  const admin = new Client(); await admin.login(U.admin);
  const other = new Client(); await other.login(U.other);
  const toggle = () => admin.post(`/admin/settings/employees/${U.other.id}/toggle-active`, {});

  assert.match((await admin.post(`/admin/settings/employees/${U.admin.id}/toggle-active`, {})).location, /error=/, 'not your own account');
  assert.equal((await toggle()).status, 302);
  assert.equal((await other.get('/employee/dashboard')).location, '/login', 'open session ended');
  assert.equal((await new Client().post('/login', { email: U.other.email, password: PW })).status, 200, 'login refused');
  assert.match((await admin.get('/admin/settings')).text, /Other Employee<span class="head-badge"[^>]*>Inactive/);

  await toggle();
  const u = readDb().users.find((x) => x.id === U.other.id);
  assert.equal(u.active, true);
  assert.equal(u.deactivated, false);
  await new Client().login(U.other);
});

test('My Profile: each person fills in their own details; bad values are dropped; it needs a login', async () => {
  assert.equal((await new Client().get('/profile')).location, '/login');
  const c = new Client();
  await c.login(U.other);
  assert.match((await c.get('/employee/dashboard')).text, /data-profile-link/);
  const saved = await c.post('/profile', { phone: ' 98765 43210 ', bloodGroup: 'O+', birthday: '1995-04-12', emergencyName: '<b>Mum</b>', emergencyPhone: '12345', address: 'Surat' });
  assert.equal(saved.location, '/profile?saved=1');
  const page = await c.get('/profile');
  assert.equal(page.status, 200);
  assert.match(page.text, /O\+/);
  assert.match(page.text, /98765 43210/);
  assert.match(page.text, /All time<\/th><td>\d+<\/td>/, "career stats table");
  assert.match(page.text, /&lt;b&gt;Mum/);
  await c.post('/profile', { bloodGroup: 'Z+', birthday: 'soon' });
  const u = readDb().users.find((x) => x.email === U.other.email);
  assert.equal(u.bloodGroup, '');
  assert.equal(u.birthday, '');
  assert.equal(u.role, 'employee');
});

test('Birthday: only on the dashboards; teammates wish once, the birthday person thanks them', async () => {
  const today = new Date(Date.now() + 5.5 * HOUR).toISOString().slice(0, 10);
  const saved = readDb();
  saved.users.find((u) => u.id === U.other.id).birthday = '1996' + today.slice(4);
  fs.writeFileSync(DB, JSON.stringify(saved));
  const star = new Client(); await star.login(U.other);
  const mate = new Client(); await mate.login(U.bansi);
  const admin = new Client(); await admin.login(U.admin);
  const viewer = new Client(); await viewer.login(U.viewer);
  const at = '/birthday/' + U.other.id;
  const wishes = () => (readDb().birthdayWishes || []).filter((w) => w.toId === U.other.id);
  try {
    for (const [c, p] of [[mate, '/employee/dashboard'], [admin, '/admin/dashboard'], [viewer, '/viewer/dashboard'], [star, '/employee/dashboard']]) {
      const html = (await c.get(p)).text;
      assert.ok(html.includes('id="bdParty"') && html.includes('data-room="' + U.other.id + '"'), p);
      assert.equal(html.includes('data-bd-lights'), c === star, 'the surprise is only for the birthday person');
    }
    for (const [c, p] of [[mate, '/employee/tasks'], [admin, '/admin/tasks'], [admin, '/admin/late'], [viewer, '/viewer/tracker'], [mate, '/leaderboard']]) {
      assert.ok(!(await c.get(p)).text.includes('bd-banner'), p);
    }
    assert.equal((await new Client().post(at + '/wish', { text: 'hi' })).location, '/login');
    assert.equal((await star.post(at + '/wish', { text: 'me' })).status, 400, 'not to yourself');
    assert.equal((await mate.post(at + '/wish', { text: '   ' })).status, 400);
    assert.equal((await mate.post('/birthday/' + U.vishnu.id + '/wish', { text: 'hi' })).status, 404, 'no birthday today');
    assert.equal(wishes().length, 0);
    await mate.post(at + '/wish', { text: 'first' });
    const room = await mate.post(at + '/wish', { text: '<b>Happy</b> ' + 'x'.repeat(300) });
    assert.ok(room.text.includes('&lt;b&gt;Happy') && !room.text.includes('<b>Happy'));
    assert.equal(wishes().length, 1, 'a second wish replaces the first');
    assert.equal(wishes()[0].text.length, 200);
    await viewer.post(at + '/wish', { text: 'from the viewer' });
    assert.equal((await mate.post(at + '/thanks', {})).status, 403);
    await star.post(at + '/thanks', { from: U.bansi.id });
    assert.deepEqual(wishes().map((w) => w.loved), [true, false]);
    await star.post(at + '/thanks', {});
    assert.deepEqual(wishes().map((w) => w.loved), [true, true]);
    assert.ok((await mate.get(at)).text.includes('says thank you'));
    assert.ok((await admin.get('/admin/preview?show=birthday')).text.includes('data-preview'));
  } finally {
    const after = readDb();
    after.users.find((u) => u.id === U.other.id).birthday = '';
    delete after.birthdayWishes;
    fs.writeFileSync(DB, JSON.stringify(after));
  }
});

test('announcements: employees see them only between the chosen times; admin adds, edits and deletes', async () => {
  const admin = new Client(); await admin.login(U.admin);
  const emp = new Client(); await emp.login(U.other);
  const send = (c, url, fields, type = 'image/png') => {
    const body = new FormData();
    Object.entries(fields).forEach(([k, v]) => body.append(k, v));
    if (type) body.append('image', new File(['x'], 'banner.png', { type }));
    return fetch(BASE + url, { method: 'POST', headers: { cookie: c.header() }, body, redirect: 'manual' });
  };
  const form = (title, from, to) => ({ title, text: 'Line <i>one</i>', startAt: localInput(from), endAt: localInput(to) });
  const mine = () => readDb().announcements.filter((a) => a.title.startsWith('Anc '));
  const onDisk = (url) => fs.existsSync(path.join(ROOT, url));
  const uploads = () => fs.readdirSync(path.join(ROOT, 'uploads')).filter((f) => f.endsWith('-banner.png')).length;
  const startFiles = uploads();

  assert.equal((await send(emp, '/admin/announcements', form('Anc sneaky', -HOUR, HOUR))).status, 403);
  await send(admin, '/admin/announcements', form('Anc live', -HOUR, HOUR));
  await send(admin, '/admin/announcements', form('Anc later', HOUR, 2 * HOUR), null);
  await send(admin, '/admin/announcements', form('Anc over', -2 * HOUR, -HOUR), null);
  // Refused: end before start, no title, not a picture. What was typed comes back; nothing is saved or left on disk.
  const bad = await send(admin, '/admin/announcements', form('Anc backwards', HOUR, -HOUR));
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /value="Anc backwards"/);
  assert.equal((await send(admin, '/admin/announcements', form(' ', -HOUR, HOUR))).status, 400);
  assert.equal((await send(admin, '/admin/announcements', form('Anc html', -HOUR, HOUR), 'text/html')).status, 400);
  assert.deepEqual(mine().map((a) => a.title), ['Anc live', 'Anc later', 'Anc over']);

  const [live, later] = mine();
  const dash = (await emp.get('/employee/dashboard')).text;
  assert.match(dash, /Anc live/);
  assert.match(dash, /class="anc-flag"[^]*?Important announcement/);
  assert.match(dash, /Line &lt;i&gt;one/);
  assert.ok(dash.includes(live.image));
  assert.doesNotMatch(dash, /Anc later|Anc over/);
  assert.doesNotMatch(dash, />Until/, 'the end time stays off the banner');
  const adminDash = (await admin.get('/admin/dashboard')).text;
  assert.match(adminDash, /class="anc-title">Anc live/);
  assert.doesNotMatch(adminDash, /class="anc-title">Anc (later|over)/);

  const page = (await admin.get('/admin/announcements')).text;
  assert.match(page, /Ends in (1 hour|\d+ minutes)/);
  assert.match(page, /Starts in (1 hour|\d+ minutes)/);
  assert.match(page, /Ended (1 hour|\d+ minutes) ago/);

  // Editing without a new picture keeps the old one; with one, replaces it.
  await send(admin, `/admin/announcements/${later.id}/edit`, form('Anc later', -HOUR, HOUR), null);
  await send(admin, `/admin/announcements/${live.id}/edit`, form('Anc live 2', -HOUR, HOUR), null);
  assert.equal(mine()[0].image, live.image);
  const two = (await emp.get('/employee/dashboard')).text;
  assert.match(two, /Anc live 2/);
  assert.match(two, /data-anc="1"/, 'arrows once there are two');
  await send(admin, `/admin/announcements/${live.id}/edit`, form('Anc live 2', -HOUR, HOUR));
  assert.notEqual(mine()[0].image, live.image);
  assert.ok(onDisk(mine()[0].image));

  for (const a of mine()) await admin.post(`/admin/announcements/${a.id}/delete`, {});
  assert.equal(mine().length, 0);
  assert.doesNotMatch((await emp.get('/employee/dashboard')).text, /class="anc"/);
  await new Promise((r) => setTimeout(r, 200)); // files are removed in the background
  assert.equal(uploads(), startFiles, 'no pictures left behind');
});

test('All Tasks: the From-To picker shows only those days', async () => {
  const admin = new Client(); await admin.login(U.admin);
  const far = await admin.get('/admin/tasks?from=2001-01-01&to=2001-01-02');
  assert.equal(far.status, 200);
  assert.match(far.text, /name="from"[^>]*value="2001-01-01"/);
  assert.match(far.text, /data-tk-filter="all"[^>]*>All <b>0<\/b>/);
});

test('A missed task done afterwards moves to Completed marked Late; a slow approval is not late', async () => {
  const emp = new Client(); await emp.login(U.other);
  const admin = new Client(); await admin.login(U.admin);
  const viewer = new Client(); await viewer.login(U.bansi);
  const day = (n) => new Date(Date.now() + 5.5 * HOUR + n * 24 * HOUR).toISOString().slice(0, 10);
  const today = day(0), ago = day(-3);
  const base = { description: '', assignedTo: U.other.id, priority: 'medium', status: 'todo', checklist: [], files: [], comments: [], blocked: false, blockedReason: '', completedAt: null };
  const db = readDb();
  db.tasks.push(Object.assign({ id: 991001, title: 'Late daily', recurrence: 'daily', startDate: today, dueDate: today, missedDates: [ago], completedDates: [] }, base),
    Object.assign({ id: 991002, title: 'Late own', recurrence: 'none', isAdditional: true, assignedById: U.other.id, startDate: ago, dueDate: ago }, base),
    Object.assign({ id: 991003, title: 'Slow approval', recurrence: 'none', startDate: today, dueDate: today }, base, { status: 'progress' }));
  fs.writeFileSync(DB, JSON.stringify(db));
  const task = (id) => readDb().tasks.find((t) => t.id === id);
  // One whole card, found by its title.
  const card = (html, title) => html.split('<article').slice(1).map((a) => a.split('</article>')[0]).filter((a) => a.includes(title));
  try {
    // The missed day has its own Done button, which finishes that day and leaves today's task alone.
    const then = card((await emp.get('/employee/tasks?from=' + ago + '&to=' + ago)).text, 'Late daily');
    assert.equal(then.length, 1);
    assert.match(then[0], new RegExp('name="day" value="' + ago + '"'));
    const done = (c, id, dayOf) => c.post('/employee/tasks/' + id + '/complete-direct', { stay: '1', back: '/employee/tasks', day: dayOf });
    await done(viewer, 991001, ago); // somebody else's task
    await done(emp, 991001, day(-5)); // a day that was not missed
    assert.deepEqual(task(991001).missedDates, [ago]);
    assert.equal(task(991001).status, 'todo', 'a wrong day never finishes today');
    await done(emp, 991001, ago);
    assert.deepEqual(task(991001).missedDates, []);
    assert.deepEqual(task(991001).lateDates, { [ago]: today });
    assert.equal(task(991001).status, 'todo');
    for (const qs of ['', '?from=' + today + '&to=' + today, '?from=' + ago + '&to=' + ago]) {
      assert.ok(card((await emp.get('/employee/tasks' + qs)).text, 'Late daily').some((a) => /is-done/.test(a) && /Late &middot; 3 days/.test(a)), 'late card on ' + qs);
    }
    // Delete removes the whole task, so only today's card has it, never a past day's.
    const all = card((await admin.get('/admin/tasks')).text, 'Late daily');
    assert.deepEqual(all.map((a) => [/Late &middot; 3 days/.test(a), a.includes('/991001/delete')]), [[false, true], [true, false]]);
    assert.doesNotMatch((await admin.get('/admin/missed?from=' + ago + '&to=' + ago)).text, /Late daily/);

    await emp.post('/employee/tasks/991002/complete-direct', { stay: '1' });
    assert.match(card((await emp.get('/employee/tasks')).text, 'Late own')[0], /Late &middot; 3 days/);

    // Both are on the admin's Late Tasks page, by the day they were finished; it is for admins only.
    const lateRows = async (qs) => { const html = (await admin.get('/admin/late' + qs)).text; return ['Late daily', 'Late own'].map((title) => html.split(title).length - 1).join(); };
    assert.equal(await lateRows(''), '1,1');
    assert.equal(await lateRows('?from=' + today + '&to=' + today + '&employee=' + U.other.id), '1,1');
    assert.equal(await lateRows('?to=' + day(-1)), '0,0');
    assert.equal(await lateRows('?employee=' + U.bansi.id), '0,0');
    assert.equal((await emp.get('/admin/late')).status, 403);

    // Sent for review on its due date, approved days later: not late.
    await emp.post('/employee/tasks/991003/submit-review', {});
    assert.ok(task(991003).submittedAt);
    const db2 = readDb();
    Object.assign(db2.tasks.find((t) => t.id === 991003), { status: 'completed', dueDate: ago, submittedAt: ago + 'T06:00:00.000Z', completedAt: new Date().toISOString() });
    fs.writeFileSync(DB, JSON.stringify(db2));
    assert.doesNotMatch(card((await emp.get('/employee/tasks')).text, 'Slow approval')[0], /Late &middot;/);
  } finally {
    const after = readDb();
    after.tasks = after.tasks.filter((t) => t.id < 991001 || t.id > 991003);
    fs.writeFileSync(DB, JSON.stringify(after));
  }
});

test('small photo copy replaces the big one only if that photo is still in use; admin only', async () => {
  const before = { ...readDb().users.find((u) => u.id === U.other.id) };
  const db = readDb();
  db.users.find((u) => u.id === U.other.id).photo = '/uploads/big.jpg';
  fs.writeFileSync(DB, JSON.stringify(db));
  const photoOf = () => readDb().users.find((u) => u.id === U.other.id).photo;
  const send = (c, old) => {
    const body = new FormData();
    body.append('old', old);
    body.append('photo', new File(['x'], 'photo.jpg', { type: 'image/jpeg' }));
    return fetch(`${BASE}/admin/settings/employees/${U.other.id}/photo`, { method: 'POST', headers: { cookie: c.header() }, body, redirect: 'manual' });
  };
  const admin = new Client(); await admin.login(U.admin);
  const other = new Client(); await other.login(U.other);

  assert.equal((await send(other, '/uploads/big.jpg')).status, 403);
  await send(admin, '/uploads/changed-meanwhile.jpg');
  assert.equal(photoOf(), '/uploads/big.jpg');
  assert.equal((await send(admin, '/uploads/big.jpg')).status, 204);
  assert.match(photoOf(), /^\/uploads\/\d+-\d+-photo\.jpg$/);

  const pic = await fetch(BASE + photoOf());
  assert.match(pic.headers.get('cache-control'), /max-age=2592000, immutable/);
  await pic.text();
  fs.unlinkSync(path.join(ROOT, photoOf()));
  const after = readDb();
  Object.assign(after.users.find((u) => u.id === U.other.id), { photo: before.photo });
  fs.writeFileSync(DB, JSON.stringify(after));
});

test('My Tasks and Missed Tasks: All / Today / Yesterday and one picked day', async () => {
  const db = readDb();
  const mk = (id, who, over) => Object.assign({ id, title: 'x', description: '', assignedTo: who.id, assignedBy: 'Test', priority: 'medium', status: 'todo', recurrence: 'none', checklist: [], attachments: [], comments: [] }, over);
  // 2026-03-02 and 03 are a Monday and a Tuesday; the Daily task has both missed.
  const ids = [990001, 990002, 990003];
  db.tasks.push(mk(ids[0], U.other, { title: 'DayBar old one', startDate: '2026-03-02', dueDate: '2026-03-02' }),
    mk(ids[1], U.admin, { title: 'DayBar admin one', startDate: '2026-03-03', dueDate: '2026-03-03' }),
    mk(ids[2], U.other, { title: 'DayBar daily', recurrence: 'daily', startDate: '2026-03-02', dueDate: '2099-01-01', missedDates: ['2026-03-02', '2026-03-03'], completedDates: [] }));
  fs.writeFileSync(DB, JSON.stringify(db));
  try {
    const emp = new Client(); await emp.login(U.other);
    const admin = new Client(); await admin.login(U.admin);
    const all = (await emp.get('/employee/tasks')).text;
    assert.match(all, /class="on" aria-current="true">All</);
    assert.match(all, /DayBar old one/);
    assert.match((await emp.get('/employee/tasks?date=2026-03-02')).text, /DayBar old one/);
    const other = (await emp.get('/employee/tasks?date=2026-03-04&q=DayBar')).text;
    assert.doesNotMatch(other, /DayBar old one/);
    assert.match(other, /<input type="hidden" name="from" value="2026-03-04">/, 'searching keeps the day');
    // From-To: both ends count, either may be left open, and the wrong way round still works.
    for (const qs of ['from=2026-03-01&to=2026-03-31', 'from=2026-03-31&to=2026-03-01', 'from=2026-03-02', 'to=2026-03-02']) {
      assert.match((await emp.get('/employee/tasks?' + qs)).text, /DayBar old one/, qs);
    }
    assert.doesNotMatch((await emp.get('/employee/tasks?from=2026-03-03&to=2026-03-31&q=DayBar')).text, /DayBar old one/);
    assert.match((await admin.get('/admin/my-tasks?date=2026-03-03')).text, /DayBar admin one/);
    assert.doesNotMatch((await admin.get('/admin/my-tasks?date=2026-03-02')).text, /DayBar admin one/);

    const misses = async (qs) => ((await admin.get('/admin/missed?employee=' + U.other.id + qs)).text.match(/DayBar daily/g) || []).length;
    assert.equal(await misses(''), 2);
    assert.equal(await misses('&date=2026-03-03'), 1);
    assert.equal(await misses('&date=2026-03-05'), 0);
    assert.equal(await misses('&from=2026-03-01&to=2026-03-02'), 1);
    assert.equal(await misses('&from=2026-03-02&to=2026-03-03'), 2);
    assert.equal(await misses('&from=2026-03-04'), 0);
    // Every page with a list of tasks has the same day bar, and the days chosen reach the list.
    const viewer = new Client(); await viewer.login(U.viewer);
    const head = new Client(); await head.login(U.head);
    for (const [c, p] of [[admin, '/admin/dashboard'], [admin, '/admin/tasks'], [admin, '/admin/review'], [admin, '/admin/reports'], [emp, '/employee/dashboard'], [emp, '/employee/submitted'], [emp, '/employee/completed'], [head, '/employee/department'], [viewer, '/viewer/dashboard']]) {
      const r = await c.get(p + '?from=2026-03-02&to=2026-03-02');
      assert.equal(r.status, 200, p);
      assert.match(r.text, /data-range/, p);
      assert.match(r.text, /name="to" value="2026-03-02"/, p);
      if (/dashboard|admin.tasks/.test(p) ) assert.match(r.text, /DayBar old one/, p);
      const later = await c.get(p + '?from=2026-03-20&to=2026-03-21&q=DayBar');
      if (/viewer|admin.tasks/.test(p)) assert.doesNotMatch(later.text, /DayBar old one/, p);
    }
    const page = (await admin.get('/admin/missed?date=2026-03-03')).text;
    assert.match(page, /Last 7 days/);
    assert.match(page, /date-picker\.js/);
    assert.equal((await admin.get('/date-picker.js')).status, 200);
  } finally {
    const after = readDb();
    after.tasks = after.tasks.filter((t) => !ids.includes(t.id));
    fs.writeFileSync(DB, JSON.stringify(after));
  }
});
