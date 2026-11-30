// Post performance sync — runs against mocked Instagram and YouTube, never the real APIs.
process.env.TZ = 'Asia/Kolkata';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-posts-test-'));
process.env.PMS_IG_TOKENS_FILE = path.join(TMP, 'tokens.json');
process.env.PMS_PICTURE_DIR = path.join(TMP, 'pictures');
delete process.env.YOUTUBE_API_KEY;
const IG = require('../lib/studio/instagram');
const YT = require('../lib/studio/youtube');
const Posts = require('../lib/studio/posts');
const Store = require('../lib/studio/store');
const W = require('../lib/studio/workflow');

const TOKEN = 'IGAA' + 'x'.repeat(60);
const KEY = 'AIza' + 'k'.repeat(35);
const now = new Date();
const thisMonth = W.localDay(now).slice(0, 7);
const lastMonth = W.localDay(new Date(now.getFullYear(), now.getMonth() - 1, 15)).slice(0, 7);
const inMonth = now.toISOString();
const before = new Date(now.getFullYear(), now.getMonth() - 1, 15, 12).toISOString();
const json = (status, body) => ({ ok: status === 200, status, json: async () => body });
let insights = true; // false = the token has no insights permission
let igDown = false;

// Fake graph.instagram.com (Product page only) and picture host.
IG.setFetch(async (url) => {
  const u = new URL(url);
  if (u.host === 'img.test') return { ok: true, headers: new Map([['content-type', 'image/jpeg']]), arrayBuffer: async () => Buffer.from('JPEG') };
  if (igDown) return json(500, { error: { message: 'Instagram is down', code: 2 } });
  if (u.pathname.endsWith('/me/media')) {
    return json(200, { data: [
      { id: '101', caption: 'Blouse reel\nsecond line', media_type: 'VIDEO', media_product_type: 'REELS', permalink: 'https://www.instagram.com/reel/A/', thumbnail_url: 'https://img.test/101', timestamp: inMonth, like_count: 40, comments_count: 3 },
      { id: '102', caption: 'Photo post', media_type: 'IMAGE', media_product_type: 'FEED', permalink: 'https://www.instagram.com/p/B/', media_url: 'https://img.test/102', timestamp: inMonth, like_count: 900, comments_count: 20 },
      { id: '103', caption: '', media_type: 'CAROUSEL_ALBUM', media_product_type: 'FEED', permalink: 'https://www.instagram.com/p/C/', timestamp: before, like_count: 5000, comments_count: 1 }
    ] });
  }
  if (u.pathname.endsWith('/insights')) {
    if (!insights) return json(400, { error: { message: 'Missing permission', code: 10 } });
    return json(200, { data: [{ name: 'views', values: [{ value: u.pathname.includes('/101/') ? 7000 : 300 }] }] });
  }
  return json(404, {});
});
// Fake googleapis.com: only the Product channel has uploads.
YT.setFetch(async (url) => {
  const u = new URL(url);
  const res = u.pathname.split('/').pop();
  if (res === 'channels') return json(200, u.searchParams.get('forHandle') === '@Rajarani_Product' ? { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] } : { items: [] });
  if (res === 'playlistItems') return json(200, { items: [{ contentDetails: { videoId: 'vidA' } }] });
  if (res === 'videos') return json(200, { items: [{ id: 'vidA', snippet: { title: 'Stitching video', publishedAt: inMonth, thumbnails: { medium: { url: 'https://img.test/vidA' } } }, statistics: { viewCount: '5000', likeCount: '50', commentCount: '4' } }] });
  return json(404, {});
});

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('posts are read from both platforms, ranked by views, and kept when a later update fails', async () => {
  const db = { socialStudio: Store.emptyStudio() };
  const deps = { loadDb: () => db, saveDb: () => {}, getStudio: Store.getStudio };
  assert.equal((await Posts.syncAll(deps)).nothing, true, 'nothing connected: nothing is fetched');

  fs.writeFileSync(process.env.PMS_IG_TOKENS_FILE, JSON.stringify({ product: { token: TOKEN } }));
  YT.saveKey(KEY);
  const r = await Posts.syncAll(deps);
  assert.deepEqual(r.synced.sort(), ['ig:product', 'yt:product']);
  assert.equal(r.failed.length, 3, 'the three channels without uploads report an error');

  const top = Posts.topPosts(db.socialStudio, { month: thisMonth });
  assert.deepEqual(top.map((p) => [p.platform, p.id, p.views]), [['ig', '101', 7000], ['yt', 'vidA', 5000], ['ig', '102', 300]], 'best views first, across platforms');
  assert.deepEqual([top[0].title, top[0].kind, top[2].kind], ['Blouse reel', 'Reel', 'Post'], 'title is the first caption line');
  assert.ok(top[0].thumb.startsWith('/uploads/top-1.jpg?v='), 'the best post gets a local thumbnail');
  assert.equal(fs.existsSync(path.join(TMP, 'pictures', 'top-3.jpg')), true);
  assert.equal(JSON.stringify(db).includes('img.test'), false, 'remote picture links are not kept');
  assert.equal(JSON.stringify(db).includes(TOKEN) || JSON.stringify(db).includes(KEY), false, 'no token or key in the database');
  const old = Posts.topPosts(db.socialStudio, { month: lastMonth });
  assert.deepEqual(old.map((p) => [p.id, p.kind, p.title, p.thumb]), [['103', 'Carousel', 'Untitled', null]], 'last month is its own list');
  assert.equal(Posts.topPosts(db.socialStudio, { month: thisMonth, platform: 'yt' }).length, 1);
  assert.equal(Posts.topPosts(db.socialStudio, { month: thisMonth, pageId: 'farma' }).length, 0);
  assert.equal(Posts.topPosts(db.socialStudio, { month: thisMonth, limit: 2 }).length, 2);

  // Without the insights permission, Instagram posts have no views and rank after posts that do, by likes.
  insights = false;
  await Posts.syncAll(deps);
  assert.deepEqual(Posts.topPosts(db.socialStudio, { month: thisMonth }).map((p) => [p.id, p.views]), [['vidA', 5000], ['102', null], ['101', null]]);

  // Instagram fails: its saved posts stay, and the error is recorded for the screen.
  igDown = true;
  const failed = await Posts.syncAll(deps);
  assert.ok(failed.failed.some((f) => f.source === 'ig:product' && /Instagram is down/.test(f.message)));
  assert.equal(Posts.topPosts(db.socialStudio, { month: thisMonth, platform: 'ig' }).length, 2);
  assert.match(Posts.postState(db.socialStudio).errors['ig:product'], /Instagram is down/);
});
