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

module.exports = { save, list };
