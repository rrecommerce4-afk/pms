function greetingWord() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

function topDateStr() {
  const d = new Date();
  const weekday = d.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase();
  const day = d.getDate();
  const month = d.toLocaleDateString('en-US', { month: 'long' }).toUpperCase();
  return `${weekday}, ${day} ${month}`;
}

function firstName(fullName) {
  return String(fullName || '').trim().split(/\s+/)[0] || '';
}

function listDateStr() {
  const d = new Date();
  const day = d.getDate();
  const month = d.toLocaleDateString('en-US', { month: 'long' }).toUpperCase();
  const year = d.getFullYear();
  return `${day} ${month} ${year}`;
}

function chipDateStr() {
  const d = new Date();
  const day = d.getDate();
  const month = d.toLocaleDateString('en-US', { month: 'short' });
  const year = d.getFullYear();
  return `${day} ${month} ${year}`;
}

function dateBadge() {
  const d = new Date();
  return {
    day: String(d.getDate()).padStart(2, '0'),
    month: d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase()
  };
}

function dashboardPathForRole(role) {
  if (role === 'admin') return '/admin/dashboard';
  if (role === 'viewer') return '/viewer/dashboard';
  return '/employee/dashboard';
}

// A plain list, not toLocaleDateString: pages format thousands of dates and that call is ~1000x slower.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatIsoDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return `${dt.getDate()} ${MONTHS[dt.getMonth()]} ${y}`;
}

// Given a YYYY-MM-DD string, returns the day before it in the same format.
function yesterdayStr(todayIso) {
  return addDays(todayIso, -1);
}

// Given a YYYY-MM-DD string, returns the date `days` after it (negative to go back), same format.
function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

// Given a YYYY-MM-DD string, returns the date `months` calendar months later, keeping the
// same day of month where possible (e.g. 5 Oct + 1 month -> 5 Nov). If the target month is
// shorter than that day, clamps to its last day (e.g. 31 Jan + 1 month -> 28/29 Feb).
function addMonths(isoDate, months) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const totalMonths = (m - 1) + months;
  const targetYear = y + Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const day = Math.min(d, lastDayOfTargetMonth);
  const dt = new Date(targetYear, targetMonth, day);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

// Whole-day difference between two YYYY-MM-DD strings (b - a), in days.
function daysBetween(aIso, bIso) {
  const [ay, am, ad] = aIso.split('-').map(Number);
  const [by, bm, bd] = bIso.split('-').map(Number);
  const a = Date.UTC(ay, am - 1, ad);
  const b = Date.UTC(by, bm - 1, bd);
  return Math.round((b - a) / 86400000);
}

// Active people whose saved birthday (YYYY-MM-DD) falls on `today`; a 29 Feb birthday is kept on 28 Feb in other years.
function birthdaysToday(users, today) {
  const md = today.slice(5);
  const leap = new Date(Number(today.slice(0, 4)), 1, 29).getDate() === 29;
  return users.filter((u) => u.active && /^\d{4}-\d{2}-\d{2}$/.test(u.birthday || '')
    && (u.birthday.slice(5) === md || (!leap && md === '02-28' && u.birthday.slice(5) === '02-29')));
}

module.exports = { birthdaysToday, greetingWord, topDateStr, firstName, dateBadge, listDateStr, chipDateStr, formatIsoDate, yesterdayStr, addDays, addMonths, daysBetween, dashboardPathForRole };
