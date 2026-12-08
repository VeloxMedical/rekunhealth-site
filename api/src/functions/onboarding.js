'use strict';
const { app } = require('@azure/functions');
const store = require('../lib/store');
const { notifyStaff } = require('../lib/notify');
const h = require('../lib/handlers');

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const clientIp = (req) => (req.headers.get('x-forwarded-for') || '').split(',')[0].trim().replace(/:\d+$/, '');

app.http('onboarding', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'onboarding',
  handler: async (req, ctx) => {
    try {
      const r = await h.submit(
        { text: await req.text(), ip: clientIp(req) },
        { save: store.save, notify: notifyStaff, log: (m) => ctx.warn(m) },
      );
      if (r.status === 200 && r.body.ref) ctx.log(`onboarding submission ${r.body.ref}`);
      return { status: r.status, headers: JSON_HEADERS, jsonBody: r.body };
    } catch (e) {
      ctx.error(`onboarding failed: ${e.message}`);
      return { status: 500, headers: JSON_HEADERS, jsonBody: { error: 'We could not save your questionnaire. Please try again or email info@rekunhealth.com.' } };
    }
  },
});

app.http('submissions', {
  methods: ['GET'],
  authLevel: 'anonymous', // protected by the staff role in staticwebapp.config.json and checked again here
  route: 'submissions',
  handler: async (req, ctx) => {
    try {
      const r = await h.submissions({ headers: req.headers }, { list: store.list });
      return { status: r.status, headers: JSON_HEADERS, jsonBody: r.body };
    } catch (e) {
      ctx.error(`submissions failed: ${e.message}`);
      return { status: 500, headers: JSON_HEADERS, jsonBody: { error: 'Could not load submissions.' } };
    }
  },
});
