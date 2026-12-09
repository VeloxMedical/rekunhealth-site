'use strict';
// Server-side checks for the practice onboarding questionnaire.
// The browser checks the same things, but the server never trusts it.

const HOSTCODE = { wehr: 'wound', mehr: 'primary', pehr: 'psych', hehr: 'hospice', intake: 'intake', hris: 'hris' };
const PRODUCTS = {
  'Wound Care EHR': 'wehr',
  'Psychiatry & Therapy EHR': 'pehr',
  'Hospice EHR': 'hehr',
  'Primary Care EHR': 'mehr',
  'Referral Intake': 'intake',
  'HR & Compliance': 'hris',
};
const STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
const SLUG = /^[a-z][a-z0-9-]{1,22}[a-z0-9]$/; // must match new-practice.sh (starts with a letter)
const EIN = /^\d{2}-?\d{7}$/;
const NPI = /^\d{10}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const RESERVED = new Set(['www', 'api', 'admin', 'staff', 'velox', 'rekun', 'mail', 'test', 'staging', 'stg']);

const MAX_STRING = 4000;
const MAX_LIST = 50;

/** Copy only plain JSON values, trim strings, cap lengths and list sizes. */
function clean(v, depth = 0) {
  if (depth > 4) return undefined;
  if (typeof v === 'string') return v.trim().slice(0, MAX_STRING);
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, MAX_LIST).map((x) => clean(x, depth + 1)).filter((x) => x !== undefined);
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 200)) {
      if (!/^[a-z][a-z0-9_]{0,40}$/i.test(k)) continue;
      const c = clean(x, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

const has = (v) => typeof v === 'string' ? v.length > 0 : v !== undefined && v !== null;

/**
 * Returns { ok: true, answers, build } or { ok: false, errors: [...] }.
 */
function validate(raw) {
  const a = clean(raw);
  const errors = [];
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, errors: ['No answers received.'] };
  const need = (k, label, re) => {
    if (!has(a[k])) errors.push(`${label} is required.`);
    else if (re && !re.test(String(a[k]))) errors.push(`${label} is not valid.`);
  };

  const products = Array.isArray(a.products) ? a.products.filter((p) => PRODUCTS[p]) : [];
  if (!products.length) errors.push('Choose at least one product.');
  a.products = products;
  const codes = products.map((p) => PRODUCTS[p]);

  need('legal', 'Legal business name');
  need('ein', 'EIN', EIN);
  need('npi', 'Group NPI', NPI);
  if (!STATES.has(a.state)) errors.push('Home state is required.');
  need('tz', 'Home time zone', /^[A-Za-z]+\/[A-Za-z_]+/);
  need('addr', 'Street address'); need('city', 'City'); need('zip', 'ZIP code', /^\d{5}(-\d{4})?$/);
  need('phone', 'Main phone');
  need('pc_name', 'Primary contact name'); need('pc_email', 'Primary contact email', EMAIL); need('pc_phone', 'Primary contact phone');
  need('ad_name', 'Practice administrator'); need('ad_email', 'Administrator email', EMAIL);
  need('baa_name', 'BAA signer name'); need('baa_title', 'BAA signer title'); need('baa_email', 'BAA signer email', EMAIL);
  need('ehr', 'Current EHR');
  need('slug', 'Practice short name', SLUG);
  if (SLUG.test(a.slug || '') && RESERVED.has(a.slug)) errors.push('That practice short name is reserved; choose another.');
  need('display', 'Display name');
  need('sig', 'Your full name'); need('sigtitle', 'Your title');
  if (a.nophi !== true) errors.push('Please confirm the questionnaire contains no patient information.');
  if (a.accurate !== true) errors.push('Please confirm the information is accurate.');
  if (codes.includes('hehr')) need('h_ccn', 'Medicare CCN');

  const locs = Array.isArray(a.locations) ? a.locations : [];
  if (!locs.length) errors.push('Add at least one location.');
  locs.forEach((l, i) => {
    if (!l || !has(l.name) || !has(l.addr) || !STATES.has(l.state) || !has(l.tz)) errors.push(`Location ${i + 1} needs a name, address, state and time zone.`);
  });
  const provs = Array.isArray(a.providers) ? a.providers : [];
  if (!provs.length) errors.push('Add at least one provider.');
  provs.forEach((p, i) => {
    if (!p || !has(p.name) || !has(p.cred) || !NPI.test(String(p.npi || ''))) errors.push(`Provider ${i + 1} needs a name, credential and 10-digit NPI.`);
  });

  if (errors.length) return { ok: false, errors };

  const build = {
    practice: {
      slug: a.slug, legal: a.legal, dba: a.dba || null, display: a.display,
      state: a.state, time_zone: String(a.tz).split(' ')[0],
      ein: a.ein, group_npi: a.npi,
    },
    products: codes,
    hosts: codes.map((c) => `${a.slug}-${HOSTCODE[c]}.rekunhealth.com`),
    locations: locs.map((l) => ({ name: l.name, state: l.state, time_zone: String(l.tz).split(' ')[0], place_of_service: l.pos ? String(l.pos).slice(0, 2) : null, medicaid_id: l.mcd || null })),
    admin: { name: a.ad_name, email: a.ad_email },
  };
  return { ok: true, answers: a, build };
}

module.exports = { validate, clean, PRODUCTS };
