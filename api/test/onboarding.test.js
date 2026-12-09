'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('../src/lib/validate');
const h = require('../src/lib/handlers');
const { notifyStaff } = require('../src/lib/notify');

const good = () => ({
  products: ['Wound Care EHR', 'Referral Intake'],
  legal: 'Sample Wound Clinic PLLC', ein: '12-3456789', npi: '1234567893',
  state: 'CO', tz: 'America/Denver (Mountain)', addr: '100 Main St', city: 'Denver', zip: '80202', phone: '303-555-0100',
  pc_name: 'Pat Lee', pc_email: 'pat@example.com', pc_phone: '303-555-0101',
  ad_name: 'Pat Lee', ad_email: 'pat@example.com',
  baa_name: 'Dr. Ann Cole', baa_title: 'Owner', baa_email: 'ann@example.com',
  ehr: 'Paper', slug: 'sample-wound', display: 'Sample Wound Clinic',
  sig: 'Pat Lee', sigtitle: 'Administrator', nophi: true, accurate: true,
  locations: [{ name: 'Main', addr: '100 Main St, Denver CO', state: 'CO', tz: 'America/Denver (Mountain)', pos: '11 Office', mcd: 'CO123' }],
  providers: [{ name: 'Ann Cole', cred: 'DO', npi: '1987654321', role: ['Rendering'] }],
});
const hdrs = (obj = {}) => ({ get: (k) => obj[k.toLowerCase()] ?? null });
const deps = () => { const saved = []; return { saved, save: async (r) => { saved.push(r); }, notify: async () => {}, list: async () => saved }; };

test('valid questionnaire builds a tenant record with hostnames', () => {
  const v = validate(good());
  assert.equal(v.ok, true);
  assert.deepEqual(v.build.products, ['wehr', 'intake']);
  assert.deepEqual(v.build.hosts, ['sample-wound-wound.rekunhealth.com', 'sample-wound-intake.rekunhealth.com']);
  assert.equal(v.build.practice.time_zone, 'America/Denver');
  assert.equal(v.build.locations[0].place_of_service, '11');
});

test('missing and malformed fields are rejected', () => {
  const a = good(); delete a.legal; a.npi = '123'; a.nophi = false; a.providers = [];
  const v = validate(a);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('Legal business name')));
  assert.ok(v.errors.some((e) => e.includes('Group NPI')));
  assert.ok(v.errors.some((e) => e.includes('patient information')));
  assert.ok(v.errors.some((e) => e.includes('provider')));
});

test('hospice requires a CCN; unknown products are dropped', () => {
  const a = good(); a.products = ['Hospice EHR', 'Made Up'];
  let v = validate(a);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('CCN')));
  a.h_ccn = '451234';
  v = validate(a);
  assert.equal(v.ok, true);
  assert.deepEqual(v.build.products, ['hehr']);
});

test('reserved and badly formed short names are refused', () => {
  for (const slug of ['velox', 'www', 'A_B', '-bad', 'x', '1clinic']) {
    const a = good(); a.slug = slug;
    assert.equal(validate(a).ok, false, slug);
  }
});

test('odd keys and oversized strings are stripped', () => {
  const a = good(); a['<script>'] = 'x'; a.payers = 'p'.repeat(10000);
  const v = validate(a);
  assert.equal(v.ok, true);
  assert.equal(v.answers['<script>'], undefined);
  assert.equal(v.answers.payers.length, 4000);
});

test('submit saves a record with a server-made reference', async () => {
  h._hits.clear();
  const d = deps();
  const r = await h.submit({ text: JSON.stringify({ answers: good(), _t: 60000 }), ip: '1.1.1.1', now: new Date('2026-12-08T18:00:00Z') }, d);
  assert.equal(r.status, 200);
  assert.match(r.body.ref, /^RHS-20261208-SAMPLE-WOUND-[0-9A-F]{4}$/);
  assert.equal(d.saved.length, 1);
  assert.equal(d.saved[0].status, 'new');
});

test('bots (honeypot or instant submit) are accepted but not saved', async () => {
  h._hits.clear();
  const d = deps();
  await h.submit({ text: JSON.stringify({ answers: good(), _t: 60000, _hp: 'spam' }), ip: '2.2.2.2' }, d);
  await h.submit({ text: JSON.stringify({ answers: good(), _t: 500 }), ip: '2.2.2.2' }, d);
  assert.equal(d.saved.length, 0);
});

test('bad JSON, invalid answers and floods get errors', async () => {
  h._hits.clear();
  const d = deps();
  assert.equal((await h.submit({ text: '{nope', ip: '3.3.3.3' }, d)).status, 400);
  const bad = good(); delete bad.ein;
  const r = await h.submit({ text: JSON.stringify({ answers: bad, _t: 60000 }), ip: '3.3.3.3' }, d);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /EIN/);
  let last;
  for (let i = 0; i < 6; i++) last = await h.submit({ text: JSON.stringify({ answers: good(), _t: 60000 }), ip: '4.4.4.4' }, d);
  assert.equal(last.status, 429);
});

test('a failed staff email does not lose the submission', async () => {
  h._hits.clear();
  const d = deps(); d.notify = async () => { throw new Error('down'); };
  const r = await h.submit({ text: JSON.stringify({ answers: good(), _t: 60000 }), ip: '5.5.5.5' }, d);
  assert.equal(r.status, 200);
  assert.equal(d.saved.length, 1);
});

test('submissions list needs sign-in and staff access', async () => {
  const d = { ...deps(), getTeam: async () => ({ members: [], etag: null }) };
  assert.equal((await h.submissions({ headers: hdrs() }, d)).status, 401);
  const p = (roles) => Buffer.from(JSON.stringify({ identityProvider: 'aad', userId: 'u1', userDetails: 'a@b.com', userRoles: roles })).toString('base64');
  assert.equal((await h.submissions({ headers: hdrs({ 'x-ms-client-principal': p(['anonymous', 'authenticated']) }) }, d)).status, 403);
  assert.equal((await h.submissions({ headers: hdrs({ 'x-ms-client-principal': p(['authenticated', 'staff']) }) }, d)).status, 200);
});

test('staff email carries a summary only, and is skipped when not configured', async () => {
  const rec = { ref: 'RHS-1', answers: good(), build: validate(good()).build };
  delete process.env.RESEND_API_KEY;
  assert.equal((await notifyStaff(rec)).sent, false);
  Object.assign(process.env, { RESEND_API_KEY: 'k', NOTIFY_TO: 'info@rekunhealth.com', NOTIFY_FROM: 'Rekun <onboarding@example.com>' });
  let sent;
  const r = await notifyStaff(rec, async (url, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200 }; });
  assert.equal(r.sent, true);
  assert.deepEqual(sent.to, ['info@rekunhealth.com']);
  assert.ok(!sent.html.includes('12-3456789'), 'EIN must not be emailed');
  assert.ok(sent.html.includes('Sample Wound Clinic'));
  delete process.env.RESEND_API_KEY;
});
