'use strict';
// Who may use the staff pages. Anyone can sign in with Microsoft; access comes from:
//   1. STAFF_ADMINS app setting (comma-separated emails): always admins, cannot be removed from the page;
//   2. the staff list kept in private storage, managed by admins on the staff page;
//   3. the Static Web Apps "staff" role (Azure invitation links), kept as a fallback: staff level.

const EMAIL = /^[^\s@,;<>"']{1,64}@[^\s@,;<>"']{1,190}\.[a-z]{2,}$/i;
const ROLES = ['staff', 'admin'];

const norm = (e) => String(e || '').trim().toLowerCase();

/** The signed-in person from the Static Web Apps client principal header, or null. */
function principal(headers) {
  const h = headers.get('x-ms-client-principal');
  if (!h) return null;
  try {
    const p = JSON.parse(Buffer.from(h, 'base64').toString('utf8'));
    const email = norm(p.userDetails);
    if (!p.userId || !email) return null;
    return { email, provider: p.identityProvider || '', roles: Array.isArray(p.userRoles) ? p.userRoles : [] };
  } catch { return null; }
}

function envAdmins() {
  return (process.env.STAFF_ADMINS || '').split(',').map(norm).filter((e) => EMAIL.test(e));
}

/** 'admin' | 'staff' | null for a signed-in person, given the stored members list. */
function roleOf(who, members) {
  if (!who) return null;
  // Emails only count from Microsoft sign-in (the only provider the site offers).
  if (who.provider === 'aad') {
    if (envAdmins().includes(who.email)) return 'admin';
    const m = (members || []).find((x) => x.email === who.email);
    if (m && ROLES.includes(m.role)) return m.role;
  }
  if (who.roles.includes('staff')) return 'staff';
  return null;
}

/** Applies an add/remove to the members list. Returns { members, change } or { error }. */
function applyChange(members, body, by, now = new Date()) {
  const action = body && body.action;
  const email = norm(body && body.email);
  if (!EMAIL.test(email)) return { error: 'Enter a valid email address.' };
  const list = (members || []).filter((m) => m && m.email);
  if (action === 'add') {
    const role = body.role === 'admin' ? 'admin' : 'staff';
    if (envAdmins().includes(email)) return { error: `${email} is a permanent admin already.` };
    const rest = list.filter((m) => m.email !== email);
    if (rest.length >= 200) return { error: 'The staff list is full (200 people).' };
    const prev = list.find((m) => m.email === email);
    const entry = { email, role, added_by: by, added_at: prev ? prev.added_at : now.toISOString(), updated_at: now.toISOString() };
    return { members: [...rest, entry].sort((a, b) => a.email.localeCompare(b.email)), change: { action: prev ? 'change-role' : 'add', email, role } };
  }
  if (action === 'remove') {
    if (envAdmins().includes(email)) return { error: `${email} is a permanent admin (STAFF_ADMINS setting) and can only be removed in Azure.` };
    if (email === by) return { error: 'You cannot remove yourself. Ask another admin.' };
    if (!list.some((m) => m.email === email)) return { error: `${email} is not on the staff list.` };
    return { members: list.filter((m) => m.email !== email), change: { action: 'remove', email } };
  }
  return { error: 'Unknown action.' };
}

module.exports = { principal, roleOf, applyChange, envAdmins, norm, EMAIL };
