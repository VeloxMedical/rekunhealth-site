'use strict';
// Practice directory for the Providers page: practice code -> practice name and the products it uses.
// Each product still runs at its own address (one per practice and product); the directory only lists them.
// Kept free of the Functions runtime so it can be unit tested.

const PRODUCTS = {
  wound: 'Wound Care EHR',
  primary: 'Medical EHR',
  psych: 'Psych EHR',
  hospice: 'Hospice EHR',
  intake: 'Referral & Intake',
  hris: 'HR (HRIS)',
};
const ORDER = Object.keys(PRODUCTS);
const CODE = /^[a-z][a-z0-9-]{1,30}$/;

/** Hostnames a tile may open: Rekun's own domain plus the practices' own domains (DIRECTORY_DOMAINS setting). */
function allowedDomains() {
  const extra = (process.env.DIRECTORY_DOMAINS || 'veloxmedicalcenter.com').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  return ['rekunhealth.com', ...extra];
}
function urlOk(u) {
  let x;
  try { x = new URL(u); } catch { return false; }
  if (x.protocol !== 'https:' || x.username || x.password || x.port) return false;
  const h = x.hostname.toLowerCase();
  return allowedDomains().some((d) => h === d || h.endsWith('.' + d));
}

/** Until Rekun staff save a directory, these practices are listed. */
const DEFAULT_PRACTICES = [
  {
    code: 'velox', name: 'Velox Medical Center',
    apps: [
      { product: 'intake', url: 'https://intake.veloxmedicalcenter.com' },
      { product: 'wound', url: 'https://wehr.veloxmedicalcenter.com' },
      { product: 'primary', url: 'https://mehr.veloxmedicalcenter.com' },
      { product: 'psych', url: 'https://pehr.veloxmedicalcenter.com' },
      { product: 'hospice', url: 'https://hehr.veloxmedicalcenter.com' },
      { product: 'hris', url: 'https://hris.veloxmedicalcenter.com' },
    ],
  },
];

const normCode = (c) => String(c || '').trim().toLowerCase();

/** The public answer for a practice code, or null. Never more than the practice name and its product links. */
function lookup(practices, code) {
  const p = (practices || []).find((x) => x.code === normCode(code) && x.active !== false);
  if (!p) return null;
  const apps = (p.apps || []).filter((a) => PRODUCTS[a.product] && urlOk(a.url))
    .sort((a, b) => ORDER.indexOf(a.product) - ORDER.indexOf(b.product))
    .map((a) => ({ product: a.product, label: PRODUCTS[a.product], url: a.url }));
  return { code: p.code, name: p.name, apps };
}

/** Applies a save/remove to the practice list. Returns { practices, change } or { error }. */
function applyChange(practices, body, by, now = new Date()) {
  const list = (practices || []).filter((p) => p && p.code);
  const code = normCode(body && body.code);
  if (!CODE.test(code)) return { error: 'Practice code: 2–31 lowercase letters, digits or hyphens, starting with a letter (e.g. velox).' };
  if (body.action === 'save') {
    const name = String(body.name || '').trim();
    if (name.length < 2 || name.length > 120) return { error: 'Enter the practice name.' };
    const apps = [];
    for (const a of Array.isArray(body.apps) ? body.apps : []) {
      const product = String(a && a.product || '');
      const url = String(a && a.url || '').trim().replace(/\/+$/, '');
      if (!url) continue;
      if (!PRODUCTS[product]) return { error: `Unknown product: ${product}` };
      if (!urlOk(url)) return { error: `${PRODUCTS[product]}: use an https:// address on ${allowedDomains().join(' or ')}.` };
      if (apps.some((x) => x.product === product)) return { error: `${PRODUCTS[product]} is listed twice.` };
      apps.push({ product, url });
    }
    if (!apps.length) return { error: 'Add at least one product address.' };
    const rest = list.filter((p) => p.code !== code);
    if (rest.length >= 1000) return { error: 'The directory is full.' };
    const prev = list.find((p) => p.code === code);
    const entry = { code, name, apps, active: body.active !== false, added_by: prev ? prev.added_by : by, added_at: prev ? prev.added_at : now.toISOString(), updated_by: by, updated_at: now.toISOString() };
    return { practices: [...rest, entry].sort((a, b) => a.code.localeCompare(b.code)), change: { kind: 'directory', action: prev ? 'update' : 'add', code, products: apps.map((a) => a.product) } };
  }
  if (body.action === 'remove') {
    if (!list.some((p) => p.code === code)) return { error: `${code} is not in the directory.` };
    return { practices: list.filter((p) => p.code !== code), change: { kind: 'directory', action: 'remove', code } };
  }
  return { error: 'Unknown action.' };
}

module.exports = { PRODUCTS, DEFAULT_PRACTICES, lookup, applyChange, urlOk, normCode, CODE };
