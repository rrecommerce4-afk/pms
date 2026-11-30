// Real YouTube subscriber counts for the four pages' channels, via the YouTube Data API v3
// (channels.list by handle, one request per channel). Shown on the TV board's followers slide.
//
// - The API key is NOT stored in db.json. It lives in the same private git-ignored file as the
//   Instagram tokens (under "youtube"), or in the YOUTUBE_API_KEY environment variable, and is
//   never sent to the browser.
// - YouTube rounds public subscriber counts down to three significant figures (1,28,832 comes
//   back as 1,28,000), so the saved numbers are as exact as YouTube gives them.
// - One reading per channel per day is saved in db.socialStudio.youtube.
// - Network calls run first; the db is loaded, updated and saved synchronously afterwards.
const C = require('./config');
const W = require('./workflow');
const IG = require('./instagram');

const MAX_SNAPSHOTS = 800;
class YtError extends Error {}
// A YtError about one channel (not found, hidden count), as opposed to the key or the network.
const channelError = (message) => Object.assign(new YtError(message), { channel: true });

let fetchImpl = (...args) => fetch(...args);
const setFetch = (fn) => { fetchImpl = fn; }; // tests only

const apiKey = () => process.env.YOUTUBE_API_KEY || (IG.readTokens().youtube || {}).apiKey || '';
function saveKey(key) {
  const tokens = IG.readTokens();
  tokens.youtube = { apiKey: key, savedAt: new Date().toISOString() };
  IG.writeTokens(tokens);
}

// One GET to the YouTube Data API (resource: 'channels', 'playlistItems', 'videos').
async function ytGet(resource, params, key) {
  const url = new URL('https://www.googleapis.com/youtube/v3/' + resource);
  Object.entries({ ...params, key }).forEach(([k, v]) => url.searchParams.set(k, v));
  let res, body;
  try {
    res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(15000) });
    body = await res.json().catch(() => ({}));
  } catch (e) {
    throw new YtError(`Could not reach YouTube (${e.name === 'TimeoutError' ? 'timed out' : 'network error'}).`);
  }
  // Only Google's message text is kept, never the request URL (it contains the key).
  if (!res.ok || body.error) throw new YtError(`YouTube API error: ${String((body.error && body.error.message) || res.status).replace(/<[^>]*>/g, '').slice(0, 200)}`);
  return body;
}

async function fetchChannel(key, handle) {
  const body = await ytGet('channels', { part: 'statistics,snippet', forHandle: handle }, key);
  const item = (body.items || [])[0];
  if (!item) throw channelError(`No YouTube channel found for ${handle}.`);
  const stats = item.statistics || {};
  const subscribers = Number(stats.subscriberCount);
  if (stats.hiddenSubscriberCount || !Number.isFinite(subscribers)) throw channelError(`${handle} hides its subscriber count, so YouTube does not return it.`);
  const thumbs = (item.snippet || {}).thumbnails || {};
  return { channelId: item.id, title: (item.snippet || {}).title || handle, subscribers, pictureUrl: (thumbs.high || thumbs.medium || thumbs.default || {}).url };
}

function ytState(studio) {
  if (!studio.youtube || typeof studio.youtube !== 'object') studio.youtube = {};
  const s = studio.youtube;
  if (!s.snapshots || typeof s.snapshots !== 'object') s.snapshots = {};
  if (!s.status || typeof s.status !== 'object') s.status = {};
  C.PAGE_IDS.forEach((p) => {
    if (!Array.isArray(s.snapshots[p])) s.snapshots[p] = [];
    if (!s.status[p] || typeof s.status[p] !== 'object') s.status[p] = {};
  });
  return s;
}

// Reads all four channels and saves today's counts. `loadDb`/`saveDb` are db.js's load/save.
async function syncAll({ loadDb, saveDb, getStudio }) {
  const key = apiKey();
  if (!key) return { noKey: true, synced: [], failed: [] };
  const results = await Promise.all(C.PAGES.map((p) => fetchChannel(key, p.youtube).then(
    // The channel picture is copied to uploads/ like the Instagram one (null when that fails).
    async (r) => ({ ok: true, pageId: p.id, r, picture: await IG.savePicture(r.pictureUrl, `yt-${p.id}`) }),
    (e) => ({ ok: false, pageId: p.id, message: e instanceof YtError ? e.message : 'Unexpected error while syncing.' })
  )));
  const db = loadDb();
  const state = ytState(getStudio(db));
  const at = new Date().toISOString();
  const today = W.localDay(new Date());
  results.forEach((x) => {
    const st = state.status[x.pageId];
    if (!x.ok) { st.lastError = x.message; st.lastErrorAt = at; return; }
    Object.assign(st, { channelId: x.r.channelId, title: x.r.title, lastFetchAt: at, lastError: null, lastErrorAt: null });
    if (x.picture) st.picture = x.picture;
    const list = state.snapshots[x.pageId];
    const snap = { date: today, subscribers: x.r.subscribers, at };
    const i = list.findIndex((s) => s.date === today);
    if (i >= 0) list[i] = snap; else list.push(snap);
    if (list.length > MAX_SNAPSHOTS) list.splice(0, list.length - MAX_SNAPSHOTS);
  });
  saveDb(db);
  return { synced: results.filter((x) => x.ok).map((x) => x.pageId), failed: results.filter((x) => !x.ok).map((x) => ({ pageId: x.pageId, message: x.message })) };
}

// Background sync while the server runs, every 3 hours. Disabled with PMS_IG_SYNC=off (the tests do this).
function startScheduler(deps) {
  if (process.env.PMS_IG_SYNC === 'off') return null;
  const run = () => syncAll(deps).catch((e) => console.error('[youtube] sync failed:', e.message));
  setTimeout(run, 25000).unref();
  return setInterval(run, 3 * 3600000).unref();
}

module.exports = { YtError, setFetch, apiKey, saveKey, ytGet, fetchChannel, ytState, syncAll, startScheduler };
