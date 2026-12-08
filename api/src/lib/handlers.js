'use strict';
// Request handling kept free of the Functions runtime so it can be unit tested.
const crypto = require('node:crypto');
const { validate } = require('./validate');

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

async function submissions({ headers }, deps) {
  if (!roles(headers).includes('staff')) return { status: 403, body: { error: 'Staff only.' } };
  return { status: 200, body: { items: await deps.list() } };
}

module.exports = { submit, submissions, makeRef, roles, limited, _hits: hits };
