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

const teamDeps = { getTeam: store.getTeam, saveTeam: store.saveTeam, audit: store.audit, auditList: store.auditList, list: store.list,
  getDirectory: store.getDirectory, saveDirectory: store.saveDirectory };
const reply = (r) => ({ status: r.status, headers: JSON_HEADERS, jsonBody: r.body });

app.http('me', {
  methods: ['GET'], authLevel: 'anonymous', route: 'me',
  handler: async (req, ctx) => {
    try { return reply(await h.me({ headers: req.headers }, teamDeps)); } catch (e) {
      ctx.error(`me failed: ${e.message}`); return reply({ status: 500, body: { error: 'Could not check your access.' } });
    }
  },
});

app.http('team', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'team',
  handler: async (req, ctx) => {
    try {
      const r = req.method === 'GET'
        ? await h.teamList({ headers: req.headers }, teamDeps)
        : await h.teamChange({ headers: req.headers, text: await req.text() }, teamDeps);
      if (req.method === 'POST' && r.status === 200) ctx.log('team changed');
      return reply(r);
    } catch (e) {
      ctx.error(`team failed: ${e.message}`); return reply({ status: 500, body: { error: 'Could not update the team.' } });
    }
  },
});

app.http('submissions', {
  methods: ['GET'],
  authLevel: 'anonymous', // sign-in required by staticwebapp.config.json; staff list checked here
  route: 'submissions',
  handler: async (req, ctx) => {
    try {
      const r = await h.submissions({ headers: req.headers }, teamDeps);
      return { status: r.status, headers: JSON_HEADERS, jsonBody: r.body };
    } catch (e) {
      ctx.error(`submissions failed: ${e.message}`);
      return { status: 500, headers: JSON_HEADERS, jsonBody: { error: 'Could not load submissions.' } };
    }
  },
});

app.http('practice', {
  methods: ['GET'], authLevel: 'anonymous', route: 'practice/{code}',
  handler: async (req, ctx) => {
    try { return reply(await h.practice({ code: req.params.code, ip: clientIp(req) }, teamDeps)); } catch (e) {
      ctx.error(`practice lookup failed: ${e.message}`); return reply({ status: 500, body: { error: 'Could not look up that practice. Please try again.' } });
    }
  },
});

app.http('directory', {
  methods: ['GET', 'POST'], authLevel: 'anonymous', route: 'directory', // sign-in required by staticwebapp.config.json; admins checked here
  handler: async (req, ctx) => {
    try {
      const r = req.method === 'GET'
        ? await h.directoryList({ headers: req.headers }, teamDeps)
        : await h.directoryChange({ headers: req.headers, text: await req.text() }, teamDeps);
      if (req.method === 'POST' && r.status === 200) ctx.log('directory changed');
      return reply(r);
    } catch (e) {
      ctx.error(`directory failed: ${e.message}`); return reply({ status: 500, body: { error: 'Could not update the directory.' } });
    }
  },
});
