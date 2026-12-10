'use strict';
// Request handling kept free of the Functions runtime so it can be unit tested.
const crypto = require('node:crypto');
const { validate } = require('./validate');
const team = require('./team');
const directory = require('./directory');

const MAX_BODY = 200 * 1024;
const MIN_FILL_MS = 8000;           // faster than this is a bot
const WINDOW_MS = 10 * 60 * 1000;   // per-IP limit: 5 submissions per 10 minutes (best effort, per instance)
const hits = new Map();

function limited(ip, now = Date.now()) {
  const list = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 5;
}

function makeRef(slug, now = new Date()) {
  const ymd = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
  return `RHS-${ymd}-${String(slug).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

/** Roles from the Static Web Apps client principal header. */
function roles(headers) {
  const h = headers.get('x-ms-client-principal');
  if (!h) return [];
  try { return JSON.parse(Buffer.from(h, 'base64').toString('utf8')).userRoles || []; } catch { return []; }
}

async function submit({ text, ip, now = new Date() }, deps) {
  if (!text || text.length > MAX_BODY) return { status: 413, body: { error: 'The questionnaire is too large.' } };
  let body;
  try { body = JSON.parse(text); } catch { return { status: 400, body: { error: 'Could not read the questionnaire.' } }; }
  // Bots: silently accept and drop.
  if (body._hp) return { status: 200, body: { ok: true, ref: 'RHS-RECEIVED' } };
  if (typeof body._t === 'number' && body._t < MIN_FILL_MS) return { status: 200, body: { ok: true, ref: 'RHS-RECEIVED' } };
  if (limited(ip || 'unknown', now.getTime())) return { status: 429, body: { error: 'Too many submissions. Please try again later or call +1 (281) 725-6182.' } };

  const v = validate(body.answers);
  if (!v.ok) return { status: 400, body: { error: v.errors[0], errors: v.errors } };

  const record = {
    ref: makeRef(v.build.practice.slug, now),
    submitted_at: now.toISOString(),
    status: 'new',
    build: v.build,
    answers: v.answers,
  };
  await deps.save(record);
  try { await deps.notify(record); } catch (e) { deps.log?.(`notify failed: ${e.message}`); }
  return { status: 200, body: { ok: true, ref: record.ref } };
}

/** Who is signed in and what they may do. deps.getTeam() -> { members, etag } */
async function access(headers, deps) {
  const who = team.principal(headers);
  if (!who) return { who: null, role: null };
  const { members, etag } = await deps.getTeam();
  return { who, role: team.roleOf(who, members), members, etag };
}

async function me({ headers }, deps) {
  const a = await access(headers, deps);
  if (!a.who) return { status: 401, body: { error: 'Sign in first.' } };
  return { status: 200, body: { email: a.who.email, role: a.role } };
}

async function submissions({ headers }, deps) {
  const a = await access(headers, deps);
  if (!a.who) return { status: 401, body: { error: 'Sign in first.' } };
  if (!a.role) return { status: 403, body: { error: 'Staff only.' } };
  return { status: 200, body: { items: await deps.list() } };
}

async function teamList({ headers }, deps) {
  const a = await access(headers, deps);
  if (!a.who) return { status: 401, body: { error: 'Sign in first.' } };
  if (a.role !== 'admin') return { status: 403, body: { error: 'Admins only.' } };
  const permanent = team.envAdmins().map((email) => ({ email, role: 'admin', permanent: true }));
  return { status: 200, body: { members: [...permanent, ...(a.members || []).filter((m) => !team.envAdmins().includes(m.email))], log: await deps.auditList() } };
}

async function teamChange({ headers, text }, deps) {
  // Only same-site script calls: a cross-site form cannot set this header.
  if (headers.get('x-requested-with') !== 'rekun') return { status: 400, body: { error: 'Bad request.' } };
  const a = await access(headers, deps);
  if (!a.who) return { status: 401, body: { error: 'Sign in first.' } };
  if (a.role !== 'admin') return { status: 403, body: { error: 'Admins only.' } };
  let body;
  try { body = JSON.parse(text || '{}'); } catch { return { status: 400, body: { error: 'Bad request.' } }; }
  const now = new Date();
  const r = team.applyChange(a.members, body, a.who.email, now);
  if (r.error) return { status: 400, body: { error: r.error } };
  try { await deps.saveTeam(r.members, a.etag); } catch (e) {
    if (e.conflict) return { status: 409, body: { error: 'Someone else changed the team at the same time. Reload and try again.' } };
    throw e;
  }
  await deps.audit({ at: now.toISOString(), by: a.who.email, ...r.change });
  return { status: 200, body: { ok: true, members: r.members } };
}

// Providers page: practice code lookups, 20 per IP per minute (best effort, per instance), so codes can't be guessed in bulk.
const LOOKUP_WINDOW_MS = 60 * 1000;
const lookups = new Map();
function lookupLimited(ip, now = Date.now()) {
  const list = (lookups.get(ip) || []).filter((t) => now - t < LOOKUP_WINDOW_MS);
  list.push(now);
  lookups.set(ip, list);
  if (lookups.size > 5000) lookups.clear();
  return list.length > 20;
}
const practicesOf = (d) => (d.practices === null ? directory.DEFAULT_PRACTICES : d.practices);

/** Public: a practice code -> the practice name and its product tiles (no other details). */
async function practice({ code, ip, now = Date.now() }, deps) {
  if (lookupLimited(ip || 'unknown', now)) return { status: 429, body: { error: 'Too many tries. Wait a minute and try again.' } };
  if (!directory.CODE.test(directory.normCode(code))) return { status: 404, body: { error: "We don't recognise that practice code. Check it with your practice administrator." } };
  const p = directory.lookup(practicesOf(await deps.getDirectory()), code);
  if (!p) return { status: 404, body: { error: "We don't recognise that practice code. Check it with your practice administrator." } };
  return { status: 200, body: p };
}

async function directoryList({ headers }, deps) {
  const a = await access(headers, deps);
  if (!a.who) return { status: 401, body: { error: 'Sign in first.' } };
  if (a.role !== 'admin') return { status: 403, body: { error: 'Admins only.' } };
  const d = await deps.getDirectory();
  return { status: 200, body: { practices: practicesOf(d), saved: d.practices !== null, products: directory.PRODUCTS } };
}

async function directoryChange({ headers, text }, deps) {
  if (headers.get('x-requested-with') !== 'rekun') return { status: 400, body: { error: 'Bad request.' } };
  const a = await access(headers, deps);
  if (!a.who) return { status: 401, body: { error: 'Sign in first.' } };
  if (a.role !== 'admin') return { status: 403, body: { error: 'Admins only.' } };
  let body;
  try { body = JSON.parse(text || '{}'); } catch { return { status: 400, body: { error: 'Bad request.' } }; }
  const d = await deps.getDirectory();
  const now = new Date();
  const r = directory.applyChange(practicesOf(d), body, a.who.email, now);
  if (r.error) return { status: 400, body: { error: r.error } };
  try { await deps.saveDirectory(r.practices, d.etag); } catch (e) {
    if (e.conflict) return { status: 409, body: { error: 'Someone else changed the directory at the same time. Reload and try again.' } };
    throw e;
  }
  await deps.audit({ at: now.toISOString(), by: a.who.email, ...r.change });
  return { status: 200, body: { ok: true, practices: r.practices } };
}

module.exports = { submit, submissions, me, teamList, teamChange, practice, directoryList, directoryChange, makeRef, roles, limited, _hits: hits, _lookups: lookups };
