'use strict';
// Submissions are stored as JSON blobs in a private container in a U.S. storage account.
const { BlobServiceClient } = require('@azure/storage-blob');

const CONTAINER = process.env.ONBOARDING_CONTAINER || 'onboarding';
let containerPromise;

function container() {
  if (!containerPromise) {
    const conn = process.env.ONBOARDING_STORAGE;
    if (!conn) throw new Error('ONBOARDING_STORAGE is not set');
    const c = BlobServiceClient.fromConnectionString(conn).getContainerClient(CONTAINER);
    containerPromise = c.createIfNotExists().then(() => c);
    containerPromise.catch(() => { containerPromise = undefined; });
  }
  return containerPromise;
}

async function save(record) {
  const c = await container();
  const d = new Date(record.submitted_at);
  const name = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${record.ref}.json`;
  const body = JSON.stringify(record, null, 2);
  await c.getBlockBlobClient(name).upload(body, Buffer.byteLength(body), {
    blobHTTPHeaders: { blobContentType: 'application/json' },
    conditions: { ifNoneMatch: '*' }, // never overwrite an earlier submission
    metadata: { slug: record.build.practice.slug, status: record.status },
  });
  return name;
}

async function list(limit = 200) {
  const c = await container();
  const names = [];
  for await (const b of c.listBlobsFlat()) names.push(b.name);
  names.sort().reverse();
  const out = [];
  for (const n of names.slice(0, limit)) {
    const buf = await c.getBlobClient(n).downloadToBuffer();
    try { out.push(JSON.parse(buf.toString('utf8'))); } catch { /* skip unreadable */ }
  }
  return out;
}

const TEAM_CONTAINER = process.env.TEAM_CONTAINER || 'staff';
let teamPromise;
function teamContainer() {
  if (!teamPromise) {
    const conn = process.env.ONBOARDING_STORAGE;
    if (!conn) throw new Error('ONBOARDING_STORAGE is not set');
    const c = BlobServiceClient.fromConnectionString(conn).getContainerClient(TEAM_CONTAINER);
    teamPromise = c.createIfNotExists().then(() => c);
    teamPromise.catch(() => { teamPromise = undefined; });
  }
  return teamPromise;
}

/** The staff list and its ETag (null when none saved yet). */
async function getTeam() {
  const c = await teamContainer();
  const b = c.getBlobClient('staff.json');
  try {
    const props = await b.getProperties();
    const buf = await b.downloadToBuffer(0, undefined, { conditions: { ifMatch: props.etag } });
    const j = JSON.parse(buf.toString('utf8'));
    return { members: Array.isArray(j.members) ? j.members : [], etag: props.etag };
  } catch (e) {
    if (e.statusCode === 404) return { members: [], etag: null };
    throw e;
  }
}

/** Saves the staff list only if nobody else changed it since it was read (409 otherwise). */
async function saveTeam(members, etag) {
  const c = await teamContainer();
  const body = JSON.stringify({ members }, null, 2);
  try {
    await c.getBlockBlobClient('staff.json').upload(body, Buffer.byteLength(body), {
      blobHTTPHeaders: { blobContentType: 'application/json' },
      conditions: etag ? { ifMatch: etag } : { ifNoneMatch: '*' },
    });
  } catch (e) {
    if (e.statusCode === 412 || e.statusCode === 409) { const err = new Error('changed'); err.conflict = true; throw err; }
    throw e;
  }
}

/** Append-only record of team changes: one blob per change. */
async function audit(entry) {
  const c = await teamContainer();
  const t = entry.at || new Date().toISOString();
  const name = `audit/${t.slice(0, 7)}/${t.replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 8)}.json`;
  const body = JSON.stringify(entry);
  await c.getBlockBlobClient(name).upload(body, Buffer.byteLength(body), { conditions: { ifNoneMatch: '*' } });
}

/** Most recent team changes, newest first. */
async function auditList(limit = 30) {
  const c = await teamContainer();
  const names = [];
  for await (const b of c.listBlobsFlat({ prefix: 'audit/' })) names.push(b.name);
  names.sort().reverse();
  const out = [];
  for (const n of names.slice(0, limit)) {
    try { out.push(JSON.parse((await c.getBlobClient(n).downloadToBuffer()).toString('utf8'))); } catch { /* skip */ }
  }
  return out;
}

/** The practice directory (Providers page) and its ETag; null practices when none saved yet (defaults apply). */
async function getDirectory() {
  const c = await teamContainer();
  const b = c.getBlobClient('directory.json');
  try {
    const props = await b.getProperties();
    const buf = await b.downloadToBuffer(0, undefined, { conditions: { ifMatch: props.etag } });
    const j = JSON.parse(buf.toString('utf8'));
    return { practices: Array.isArray(j.practices) ? j.practices : [], etag: props.etag };
  } catch (e) {
    if (e.statusCode === 404) return { practices: null, etag: null };
    throw e;
  }
}

/** Saves the directory only if nobody else changed it since it was read. */
async function saveDirectory(practices, etag) {
  const c = await teamContainer();
  const body = JSON.stringify({ practices }, null, 2);
  try {
    await c.getBlockBlobClient('directory.json').upload(body, Buffer.byteLength(body), {
      blobHTTPHeaders: { blobContentType: 'application/json' },
      conditions: etag ? { ifMatch: etag } : { ifNoneMatch: '*' },
    });
  } catch (e) {
    if (e.statusCode === 412 || e.statusCode === 409) { const err = new Error('changed'); err.conflict = true; throw err; }
    throw e;
  }
}

module.exports = { save, list, getTeam, saveTeam, audit, auditList, getDirectory, saveDirectory };
