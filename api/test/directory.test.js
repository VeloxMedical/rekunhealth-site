'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('../src/lib/handlers');
const directory = require('../src/lib/directory');

const hdr = (obj) => ({ get: (k) => obj[k.toLowerCase()] ?? null });
const who = (email) => Buffer.from(JSON.stringify({ identityProvider: 'aad', userId: 'u-' + email, userDetails: email, userRoles: ['anonymous', 'authenticated'] })).toString('base64');
const as = (email, extra = { 'x-requested-with': 'rekun' }) => hdr({ 'x-ms-client-principal': who(email), ...extra });

function deps(practices = null) {
  const state = { practices, etag: practices ? 'd1' : null, log: [], n: 1 };
  return {
    state,
    getTeam: async () => ({ members: [{ email: 'staff@rekunhealth.com', role: 'staff' }], etag: 't1' }),
    getDirectory: async () => ({ practices: state.practices, etag: state.etag }),
    saveDirectory: async (p, etag) => { if (etag !== state.etag) { const e = new Error('x'); e.conflict = true; throw e; } state.practices = p; state.etag = 'd' + (++state.n); },
    audit: async (e) => { state.log.push(e); },
  };
}
const save = (body, d, email = 'owner@rekunhealth.com') => h.directoryChange({ headers: as(email), text: JSON.stringify({ action: 'save', ...body }) }, d);
let ip = 0;
const look = (code, d) => h.practice({ code, ip: `10.0.0.${++ip}` }, d);

test.beforeEach(() => { process.env.STAFF_ADMINS = 'owner@rekunhealth.com'; delete process.env.DIRECTORY_DOMAINS; });

test('velox is listed by default, with its products in a fixed order and nothing else', async () => {
  const r = await look('VELOX ', deps());
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'Velox Medical Center');
  assert.deepEqual(r.body.apps.map((a) => a.product), ['wound', 'primary', 'psych', 'hospice', 'intake', 'hris']);
  assert.equal(r.body.apps[0].url, 'https://wehr.veloxmedicalcenter.com');
  assert.deepEqual(Object.keys(r.body).sort(), ['apps', 'code', 'name']);
});

test('unknown or malformed codes get the same 404', async () => {
  const d = deps();
  for (const c of ['nobody', '../x', '', 'a']) {
    const r = await look(c, d);
    assert.equal(r.status, 404);
    assert.match(r.body.error, /recognise/);
  }
});

test('lookups are rate limited per address', async () => {
  const d = deps(), now = Date.now();
  for (let i = 0; i < 20; i++) assert.equal((await h.practice({ code: 'velox', ip: '9.9.9.9', now }, d)).status, 200);
  assert.equal((await h.practice({ code: 'velox', ip: '9.9.9.9', now }, d)).status, 429);
  assert.equal((await h.practice({ code: 'velox', ip: '9.9.9.9', now: now + 61_000 }, d)).status, 200);
});

test('admin adds a practice; it can be looked up, updated, deactivated and removed, and every change is logged', async () => {
  const d = deps();
  const r = await save({ code: 'demo', name: 'Rekun Demo Clinic', apps: [{ product: 'psych', url: 'https://demo-psych-stg.rekunhealth.com/' }, { product: 'wound', url: 'https://demo-wound-stg.rekunhealth.com' }] }, d);
  assert.equal(r.status, 200);
  assert.ok(d.state.practices.some((p) => p.code === 'velox')); // the defaults are kept when the directory is first saved
  assert.deepEqual((await look('demo', d)).body.apps.map((a) => [a.product, a.url]), [['wound', 'https://demo-wound-stg.rekunhealth.com'], ['psych', 'https://demo-psych-stg.rekunhealth.com']]);
  assert.equal((await save({ code: 'demo', name: 'Rekun Demo', apps: [{ product: 'hospice', url: 'https://demo-hospice-stg.rekunhealth.com' }] }, d)).status, 200);
  assert.deepEqual((await look('demo', d)).body.apps.map((a) => a.label), ['Hospice EHR']);
  assert.equal((await save({ code: 'demo', name: 'Rekun Demo', active: false, apps: [{ product: 'hospice', url: 'https://demo-hospice-stg.rekunhealth.com' }] }, d)).status, 200);
  assert.equal((await look('demo', d)).status, 404);
  assert.equal((await h.directoryChange({ headers: as('owner@rekunhealth.com'), text: JSON.stringify({ action: 'remove', code: 'demo' }) }, d)).status, 200);
  assert.deepEqual(d.state.log.map((l) => [l.kind, l.action, l.code]), [['directory', 'add', 'demo'], ['directory', 'update', 'demo'], ['directory', 'update', 'demo'], ['directory', 'remove', 'demo']]);
});

test('tiles can only open https addresses on Rekun or practice domains', async () => {
  const d = deps();
  for (const url of ['http://demo-wound.rekunhealth.com', 'https://evil.example.com', 'https://rekunhealth.com.evil.com', 'https://user:pw@x.rekunhealth.com', 'javascript:alert(1)']) {
    const r = await save({ code: 'demo', name: 'Demo', apps: [{ product: 'wound', url }] }, d);
    assert.equal(r.status, 400, url);
  }
  assert.equal((await save({ code: 'demo', name: 'Demo', apps: [{ product: 'nope', url: 'https://x.rekunhealth.com' }] }, d)).status, 400);
  assert.equal((await save({ code: 'demo', name: 'Demo', apps: [] }, d)).status, 400);
  assert.equal(directory.urlOk('https://acme-wound.rekunhealth.com'), true);
});

test('only admins change or list the directory, only from the page, and simultaneous edits never overwrite', async () => {
  const d = deps();
  assert.equal((await save({ code: 'demo', name: 'Demo', apps: [{ product: 'wound', url: 'https://demo-wound.rekunhealth.com' }] }, d, 'staff@rekunhealth.com')).status, 403);
  assert.equal((await h.directoryList({ headers: as('staff@rekunhealth.com') }, d)).status, 403);
  assert.equal((await h.directoryList({ headers: hdr({}) }, d)).status, 401);
  assert.equal((await h.directoryChange({ headers: as('owner@rekunhealth.com', {}), text: '{}' }, d)).status, 400); // no X-Requested-With
  const list = await h.directoryList({ headers: as('owner@rekunhealth.com') }, d);
  assert.equal(list.status, 200);
  assert.equal(list.body.saved, false);
  d.state.etag = 'someone-else';
  d.getDirectory = async () => ({ practices: [], etag: 'stale' });
  assert.equal((await save({ code: 'demo', name: 'Demo', apps: [{ product: 'wound', url: 'https://demo-wound.rekunhealth.com' }] }, d)).status, 409);
});
