# www.rekunhealth.com

Rekun Health Systems marketing site and practice onboarding questionnaire, hosted on **Azure Static Web Apps** (Free plan) with a managed Functions API.

```
src/index.html                 the whole site (home, #onboarding form, #submissions staff page)
src/staticwebapp.config.json   staff-only route, security headers, Node 20 API
api/                           Azure Functions (Node 20, v4 model)
  POST /api/onboarding         validate → save JSON to Blob storage → optional staff email (Resend)
  GET  /api/submissions        staff role only; returns saved submissions for the staff page
scripts/azure-setup.sh         one-time Azure setup, run in Cloud Shell
.github/workflows/deploy.yml   test + deploy on every push to main
```

## How a submission flows
1. A practice opens `https://www.rekunhealth.com/#onboarding` and fills the questionnaire (draft kept in their browser).
2. The API re-checks every required answer (EIN, NPIs, state, short name, contacts, no-PHI attestation, CCN for hospice), drops bots (hidden field, under 8 s fill time, 5 per IP per 10 min), and builds the tenant record: practice slug, home state, IANA time zone, products and hostnames (`<slug>-<product>.rekunhealth.com`), locations and app admin.
3. The record is saved as `onboarding/<yyyy>/<mm>/<ref>.json` in a private container in a U.S. (Central US) storage account. Existing submissions are never overwritten.
4. If configured, staff get an email with a summary only (practice, state, products, contact). EINs, NPIs and other details stay in storage.
5. Staff sign in with Microsoft at `/#submissions` to see each build sheet and copy the ready `new-practice.sh` command.

## Staff access
Anyone can sign in with Microsoft; the API decides what they see:
- **Permanent admins**: the `STAFF_ADMINS` app setting (`./scripts/azure-setup.sh admins ...`). Cannot be changed from the page.
- **Team list**: admins add or remove people (Staff or Admin) on the staff page's Team panel. Stored as `staff.json` in the private `staff` container, saved with ETag checks so simultaneous edits never overwrite each other; every change is logged under `audit/` in the same container.
- **Fallback**: Azure invitation links with the `staff` role (`./scripts/azure-setup.sh invite ...`) still give staff access.

The form says not to enter patient information and requires a no-PHI attestation.

## Setup (once)
In Azure Cloud Shell (Bash):
```bash
cd ~ && git clone https://github.com/VeloxMedical/rekunhealth-site.git
cd ~/rekunhealth-site
./scripts/azure-setup.sh create        # storage, Static Web App, settings, GitHub secret, first deploy
# cPanel (Namecheap hosting) -> Zone Editor: set CNAME www -> the default hostname it prints
./scripts/azure-setup.sh domains       # attaches www.rekunhealth.com (free managed certificate)
# cPanel -> Redirects: permanent 301 rekunhealth.com -> https://www.rekunhealth.com/
./scripts/azure-setup.sh status
./scripts/azure-setup.sh admins you@yourdomain.com   # permanent admin of the staff page
```

App settings (set by the script): `ONBOARDING_STORAGE`, `SITE_URL`, `NOTIFY_TO`, and optionally `RESEND_API_KEY` + `NOTIFY_FROM` for staff emails.

## DNS
rekunhealth.com's nameservers are Namecheap hosting (`dns1/dns2.namecheaphosting.com`), so records are edited in the hosting cPanel Zone Editor. Email (MX `mx1-3-hosting.jellyfish.systems`) stays on that hosting and is not affected. Only `www` points to Azure; the bare domain stays on the hosting and redirects to www.

## Develop
```bash
cd api && npm ci && npm test
```
Every push to `main` runs the tests and deploys.
