'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('../src/lib/handlers');
const team = require('../src/lib/team');

const hdr = (obj) => ({ get: (k) => obj[k.toLowerCase()] ?? null });
const who = (email, { provider = 'aad', roles = ['anonymous', 'authenticated'] } = {}) =>
  Buffer.from(JSON.stringify({ identityProvider: provider, userId: 'u-' + email, userDetails: email, userRoles: roles })).toString('base64');
const as = (email, opts, extra = {}) => hdr({ 'x-ms-client-principal': who(email, opts), ...extra });

function deps(initial = []) {
  const state = { members: initial, etag: initial.length ? 'e1' : null, log: [], n: 1 };
  return {
    state,
    getTeam: async () => ({ members: state.members, etag: state.etag }),
    saveTeam: async (m, etag) => { if (etag !== state.etag) { const e = new Error('x'); e.conflict = true; throw e; } state.members = m; state.etag = 'e' + (++state.n); },
    audit: async (e) => { state.log.push(e); },
    auditList: async () => state.log.slice().reverse(),
    list: async () => [{ ref: 'RHS-1' }],
  };
}
const post = (email, body, d, extra = { 'x-requested-with': 'rekun' }) => h.teamChange({ headers: as(email, undefined, extra), text: JSON.stringify(body) }, d);

test.beforeEach(() => { process.env.STAFF_ADMINS = 'Owner@RekunHealth.com'; });

test('permanent admin from STAFF_ADMINS (case-insensitive)', async () => {
  const r = await h.me({ headers: as('owner@rekunhealth.com') }, deps());
  assert.deepEqual(r.body, { email: 'owner@rekunhealth.com', role: 'admin' });
});

test('signed-in stranger has no role and cannot see submissions; signed-out gets 401', async () => {
  const d = deps();
  assert.equal((await h.me({ headers: as('x@gmail.com') }, d)).body.role, null);
  assert.equal((await h.submissions({ headers: as('x@gmail.com') }, d)).status, 403);
  assert.equal((await h.submissions({ headers: hdr({}) }, d)).status, 401);
});

test('admin adds staff; staff then sees submissions but cannot manage the team', async () => {
  const d = deps();
  const r = await post('owner@rekunhealth.com', { action: 'add', email: ' Jane@RekunHealth.com ', role: 'staff' }, d);
  assert.equal(r.status, 200);
  assert.equal(d.state.members[0].email, 'jane@rekunhealth.com');
  assert.equal(d.state.members[0].added_by, 'owner@rekunhealth.com');
  assert.equal((await h.submissions({ headers: as('jane@rekunhealth.com') }, d)).status, 200);
  assert.equal((await h.teamList({ headers: as('jane@rekunhealth.com') }, d)).status, 403);
  assert.equal((await post('jane@rekunhealth.com', { action: 'add', email: 'bob@x.com' }, d)).status, 403);
  assert.equal(d.state.log.length, 1);
  assert.deepEqual({ ...d.state.log[0], at: undefined }, { at: undefined, by: 'owner@rekunhealth.com', action: 'add', email: 'jane@rekunhealth.com', role: 'staff' });
});

test('added admin can manage; role change and removal are logged; removal is immediate', async () => {
  const d = deps();
  await post('owner@rekunhealth.com', { action: 'add', email: 'ann@rekunhealth.com', role: 'admin' }, d);
  await post('ann@rekunhealth.com', { action: 'add', email: 'bob@rekunhealth.com' }, d);
  await post('ann@rekunhealth.com', { action: 'add', email: 'bob@rekunhealth.com', role: 'admin' }, d);
  assert.equal(d.state.members.find((m) => m.email === 'bob@rekunhealth.com').role, 'admin');
  await post('ann@rekunhealth.com', { action: 'remove', email: 'bob@rekunhealth.com' }, d);
  assert.equal((await h.submissions({ headers: as('bob@rekunhealth.com') }, d)).status, 403);
  assert.deepEqual(d.state.log.map((l) => l.action), ['add', 'add', 'change-role', 'remove']);
  const list = await h.teamList({ headers: as('ann@rekunhealth.com') }, d);
  assert.equal(list.body.members[0].permanent, true);
  assert.equal(list.body.log[0].action, 'remove');
});

test('guards: permanent admin, self-removal, bad email, unknown person, missing header', async () => {
  const d = deps();
  await post('owner@rekunhealth.com', { action: 'add', email: 'ann@rekunhealth.com', role: 'admin' }, d);
  assert.match((await post('ann@rekunhealth.com', { action: 'remove', email: 'owner@rekunhealth.com' }, d)).body.error, /permanent admin/);
  assert.match((await post('ann@rekunhealth.com', { action: 'remove', email: 'ann@rekunhealth.com' }, d)).body.error, /yourself/);
  assert.equal((await post('ann@rekunhealth.com', { action: 'add', email: 'not-an-email' }, d)).status, 400);
  assert.equal((await post('ann@rekunhealth.com', { action: 'remove', email: 'nobody@x.com' }, d)).status, 400);
  assert.equal((await post('ann@rekunhealth.com', { action: 'add', email: 'z@x.com' }, d, {})).status, 400);
});

test('concurrent edits are refused instead of overwriting', async () => {
  const d = deps([{ email: 'ann@rekunhealth.com', role: 'admin' }]);
  const orig = d.getTeam;
  d.getTeam = async () => { const t = await orig(); d.state.etag = 'someone-else'; return t; };
  assert.equal((await post('ann@rekunhealth.com', { action: 'add', email: 'z@x.com' }, d)).status, 409);
});

test('emails only count from Microsoft sign-in; Azure "staff" invitations still work', async () => {
  const d = deps([{ email: 'jane@rekunhealth.com', role: 'admin' }]);
  assert.equal((await h.me({ headers: as('jane@rekunhealth.com', { provider: 'github' }) }, d)).body.role, null);
  assert.equal((await h.me({ headers: as('old@x.com', { provider: 'github', roles: ['authenticated', 'staff'] }) }, d)).body.role, 'staff');
});
