// YouTube subscriber sync — runs against a mocked fetch, never the real API.
process.env.TZ = 'Asia/Kolkata';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-yt-test-'));
process.env.PMS_IG_TOKENS_FILE = path.join(TMP, 'tokens.json');
process.env.PMS_PICTURE_DIR = path.join(TMP, 'pictures');
delete process.env.YOUTUBE_API_KEY;
const YT = require('../lib/studio/youtube');
const IG = require('../lib/studio/instagram');
const Store = require('../lib/studio/store');

const KEY = 'AIza' + 'k'.repeat(35);
const json = (status, body) => ({ ok: status === 200, status, json: async () => body });
// Fake googleapis.com: three channels answer, the Stencil channel does not exist.
YT.setFetch(async (url) => {
  const u = new URL(url);
  if (u.searchParams.get('key') !== KEY) return json(400, { error: { message: 'API key not valid. Please pass a valid API key.' } });
  const handle = u.searchParams.get('forHandle');
  if (handle === '@Rajarani_Stencils') return json(200, { items: [] });
  return json(200, { items: [{ id: 'UC' + handle, snippet: { title: 'Channel ' + handle, thumbnails: { default: { url: 'https://img.test/small' }, high: { url: 'https://img.test/' + handle } } }, statistics: { subscriberCount: handle === '@Rajarani_Product' ? '128000' : '950', hiddenSubscriberCount: false } }] });
});

// Fake picture host: the Product picture is an image, every other address answers with a web page.
IG.setFetch(async (url) => {
  const image = url === 'https://img.test/@Rajarani_Product';
  return { ok: true, headers: new Map([['content-type', image ? 'image/jpeg' : 'text/html']]), arrayBuffer: async () => Buffer.from(image ? 'JPEGDATA' : '<html>') };
});

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('subscriber counts are saved once per day per channel; a missing channel is an error, not a number', async () => {
  const db = { socialStudio: Store.emptyStudio() };
  const deps = { loadDb: () => db, saveDb: () => {}, getStudio: Store.getStudio };
  assert.equal((await YT.syncAll(deps)).noKey, true, 'nothing is fetched without a key');
  await assert.rejects(YT.fetchChannel('wrong-key-wrong-key-wrong', '@Rajarani_Product'), (e) => /API key not valid/.test(e.message) && !e.channel);
  await assert.rejects(YT.fetchChannel(KEY, '@Rajarani_Stencils'), (e) => e.channel === true, 'a missing channel is not a key problem');

  YT.saveKey(KEY);
  assert.equal(IG.readTokens().youtube.apiKey, KEY, 'the key is kept in the private token file');
  assert.equal(JSON.stringify(db).includes(KEY), false);
  const first = await YT.syncAll(deps);
  assert.deepEqual(first.synced, ['product', 'farma', 'butterpaper']);
  assert.match(first.failed[0].message, /No YouTube channel found for @Rajarani_Stencils/);
  await YT.syncAll(deps);
  const state = YT.ytState(db.socialStudio);
  assert.equal(state.snapshots.product.length, 1, 'a second reading on the same day replaces the first');
  assert.equal(state.snapshots.product[0].subscribers, 128000);
  assert.equal(state.snapshots.farma[0].subscribers, 950);
  assert.equal(state.snapshots.stencil.length, 0);
  assert.equal(state.status.product.lastError, null);
  // The channel picture is copied to the server; an address that is not an image is ignored, not saved.
  assert.ok(state.status.product.picture.startsWith('/uploads/yt-product.jpg?v='));
  assert.equal(fs.readFileSync(path.join(TMP, 'pictures', 'yt-product.jpg'), 'utf8'), 'JPEGDATA');
  assert.equal(state.status.farma.picture, undefined);
  assert.equal(fs.existsSync(path.join(TMP, 'pictures', 'yt-farma.jpg')), false);
  assert.equal(await IG.savePicture('http://img.test/@Rajarani_Product', 'x'), null, 'only https addresses are fetched');
  assert.equal(JSON.stringify(db).includes(KEY), false, 'the key never reaches the database');
});
