'use strict';
// Optional staff alert through Resend. Only a summary goes in the email; full answers stay in storage.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function notifyStaff(record, fetchImpl = globalThis.fetch) {
  const key = process.env.RESEND_API_KEY;
  const to = process.env.NOTIFY_TO;
  const from = process.env.NOTIFY_FROM;
  if (!key || !to || !from) return { sent: false, reason: 'not configured' };
  const a = record.answers, b = record.build;
  const site = process.env.SITE_URL || 'https://www.rekunhealth.com';
  const html = `<p>A new practice onboarding questionnaire was submitted.</p>
<table cellpadding="4">
<tr><td><b>Reference</b></td><td>${esc(record.ref)}</td></tr>
<tr><td><b>Practice</b></td><td>${esc(a.display || a.legal)}</td></tr>
<tr><td><b>State</b></td><td>${esc(b.practice.state)}</td></tr>
<tr><td><b>Products</b></td><td>${esc(b.products.join(', '))}</td></tr>
<tr><td><b>Contact</b></td><td>${esc(a.pc_name)} · ${esc(a.pc_email)} · ${esc(a.pc_phone)}</td></tr>
</table>
<p><a href="${esc(site)}/#submissions">Open the submissions page</a> (staff sign-in required).</p>`;
  const r = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': record.ref },
    body: JSON.stringify({
      from, to: to.split(',').map((s) => s.trim()).filter(Boolean),
      reply_to: a.pc_email,
      subject: `New practice onboarding: ${a.display || a.legal} (${record.ref})`,
      html,
    }),
  });
  return { sent: r.ok, status: r.status };
}

module.exports = { notifyStaff };
