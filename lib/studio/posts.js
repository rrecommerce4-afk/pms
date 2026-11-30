// Post performance: the recent posts of each page on Instagram and YouTube, with their numbers
// (views, likes, comments), so the team can see which posts worked. Shown on the Studio's
// "Top Posts" screen and on the TV board.
//
// - Instagram: the account's last 50 posts through the connected page token. Likes and comments
//   come with the basic permission; views need the insights permission
//   (instagram_business_manage_insights) and stay empty (null) without it.
// - YouTube: the channel's last 50 uploads through the saved API key (public views, likes, comments).
// - Posts are found from the accounts themselves, so nobody has to paste links anywhere.
// - Saved in db.socialStudio.posts, replaced on every sync. Network calls run first; the db is
//   loaded, updated and saved synchronously afterwards.
const C = require('./config');
const W = require('./workflow');
const IG = require('./instagram');
const YT = require('./youtube');

const PER_PAGE = 50;
const INSIGHT_DAYS = 35; // Instagram views are asked for posts this recent only (one request per post)
const INSIGHT_MAX = 30;
const TOP_THUMBS = 8; // thumbnails are copied to uploads/ for this many top posts of the month

const num = (v) => (v === undefined || v === null || !Number.isFinite(Number(v)) ? null : Number(v));
const firstLine = (s) => String(s || '').split('\n')[0].trim().slice(0, 120);

async function igPosts(pageId, token) {
  const body = await IG.igGet(`/${IG.API_VERSION}/me/media`, { fields: 'id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count', limit: String(PER_PAGE), access_token: token });
  const posts = (body.data || []).filter((m) => m && m.id && m.timestamp).map((m) => ({
    id: String(m.id), platform: 'ig', pageId, title: firstLine(m.caption) || 'Untitled', url: m.permalink || '', at: new Date(m.timestamp).toISOString(),
    kind: m.media_product_type === 'REELS' ? 'Reel' : m.media_type === 'CAROUSEL_ALBUM' ? 'Carousel' : m.media_type === 'VIDEO' ? 'Video' : 'Post',
    views: null, likes: num(m.like_count), comments: num(m.comments_count),
    thumbUrl: m.thumbnail_url || (m.media_type === 'VIDEO' ? null : m.media_url) || null
  }));
  // Views: one request per recent post. Without the insights permission every request is refused,
  // so the loop stops after three refusals in a row instead of spending a request on each post.
  const since = Date.now() - INSIGHT_DAYS * 86400000;
  let refused = 0;
  for (const p of posts.filter((x) => Date.parse(x.at) >= since).slice(0, INSIGHT_MAX)) {
    if (refused >= 3) break;
    try {
      const ins = await IG.igGet(`/${IG.API_VERSION}/${encodeURIComponent(p.id)}/insights`, { metric: 'views', access_token: token });
      const metric = (ins.data || []).find((d) => d.name === 'views');
      p.views = num(metric && (metric.total_value ? metric.total_value.value : (metric.values || [{}])[0].value));
      refused = 0;
    } catch (e) {
      refused++;
    }
  }
  return posts;
}

async function ytPosts(pageId, handle, key) {
  const ch = await YT.ytGet('channels', { part: 'contentDetails', forHandle: handle }, key);
  const uploads = ch.items && ch.items[0] && ch.items[0].contentDetails && ch.items[0].contentDetails.relatedPlaylists.uploads;
  if (!uploads) throw new YT.YtError(`No YouTube channel found for ${handle}.`);
  const list = await YT.ytGet('playlistItems', { part: 'contentDetails', playlistId: uploads, maxResults: String(PER_PAGE) }, key);
  const ids = (list.items || []).map((i) => i.contentDetails && i.contentDetails.videoId).filter(Boolean);
  if (!ids.length) return [];
  const vids = await YT.ytGet('videos', { part: 'snippet,statistics', id: ids.join(','), maxResults: String(PER_PAGE) }, key);
  return (vids.items || []).filter((v) => v && v.id && v.snippet && v.snippet.publishedAt).map((v) => {
    const st = v.statistics || {};
    const th = v.snippet.thumbnails || {};
    return {
      id: String(v.id), platform: 'yt', pageId, title: firstLine(v.snippet.title) || 'Untitled', url: `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`, at: new Date(v.snippet.publishedAt).toISOString(),
      kind: 'Video', views: num(st.viewCount), likes: num(st.likeCount), comments: num(st.commentCount), thumbUrl: (th.medium || th.high || th.default || {}).url || null
    };
  });
}

function postState(studio) {
  if (!studio.posts || typeof studio.posts !== 'object') studio.posts = {};
  const s = studio.posts;
  if (!Array.isArray(s.list)) s.list = [];
  if (!s.errors || typeof s.errors !== 'object') s.errors = {};
  return s;
}

// Best first: by views; posts whose views are not known come after those that have them, by likes.
const byPerformance = (a, b) => (b.views !== null) - (a.views !== null) || (b.views || 0) - (a.views || 0) || (b.likes || 0) - (a.likes || 0) || b.at.localeCompare(a.at);

// Posts published in `month` ("YYYY-MM", business time zone), optionally for one page / platform, best first.
function topPosts(studio, { month, pageId, platform, limit }) {
  const list = postState(studio).list.filter((p) => (!month || W.localDay(p.at).slice(0, 7) === month) && (!pageId || p.pageId === pageId) && (!platform || p.platform === platform));
  return list.sort(byPerformance).slice(0, limit || list.length);
}

// Reads every connected Instagram page and every YouTube channel. A source that fails keeps its
// previously saved posts and records the error; the others are still updated.
async function syncAll({ loadDb, saveDb, getStudio }) {
  const tokens = IG.readTokens();
  const key = YT.apiKey();
  const jobs = [];
  C.PAGES.forEach((p) => {
    if (tokens[p.id] && tokens[p.id].token) jobs.push({ source: `ig:${p.id}`, run: () => igPosts(p.id, tokens[p.id].token) });
    if (key) jobs.push({ source: `yt:${p.id}`, run: () => ytPosts(p.id, p.youtube, key) });
  });
  if (!jobs.length) return { nothing: true, synced: [], failed: [] };
  const results = await Promise.all(jobs.map((j) => j.run().then(
    (posts) => ({ source: j.source, posts }),
    (e) => ({ source: j.source, message: e instanceof IG.IgError || e instanceof YT.YtError ? e.message : 'Unexpected error while reading posts.' })
  )));

  const merge = (state) => results.forEach((r) => {
    const [platform, pageId] = r.source.split(':');
    if (!r.posts) { state.errors[r.source] = r.message; return; }
    delete state.errors[r.source];
    state.list = state.list.filter((p) => !(p.platform === platform && p.pageId === pageId)).concat(r.posts);
  });
  // Thumbnails for this month's best posts are copied to uploads/ under fixed names (top-1.jpg ...),
  // so the folder never grows; every other post has none. Chosen on a throwaway read of the db,
  // so this download also finishes before the db is loaded for saving.
  const preview = postState(getStudio(loadDb()));
  merge(preview);
  const month = W.localDay(new Date()).slice(0, 7);
  const best = preview.list.filter((p) => p.thumbUrl && W.localDay(p.at).slice(0, 7) === month).sort(byPerformance).slice(0, TOP_THUMBS);
  const saved = await Promise.all(best.map((p, i) => IG.savePicture(p.thumbUrl, `top-${i + 1}`)));
  const thumbOf = new Map(best.map((p, i) => [`${p.platform}:${p.id}`, saved[i]]));

  const db = loadDb();
  const state = postState(getStudio(db));
  merge(state);
  state.list.forEach((p) => {
    p.thumb = thumbOf.get(`${p.platform}:${p.id}`) || null;
    delete p.thumbUrl; // Instagram's links are long and expire; nothing reads them after this point
  });
  state.syncedAt = new Date().toISOString();
  saveDb(db);
  return { synced: results.filter((r) => r.posts).map((r) => r.source), failed: results.filter((r) => !r.posts).map((r) => ({ source: r.source, message: r.message })) };
}

// Background sync while the server runs, every 6 hours. Disabled with PMS_IG_SYNC=off (the tests do this).
function startScheduler(deps) {
  if (process.env.PMS_IG_SYNC === 'off') return null;
  const run = () => syncAll(deps).catch((e) => console.error('[posts] sync failed:', e.message));
  setTimeout(run, 40000).unref();
  return setInterval(run, 6 * 3600000).unref();
}

module.exports = { postState, topPosts, syncAll, startScheduler };
