#!/usr/bin/env bash
# Sets up hosting for www.rekunhealth.com in Azure. Run in Azure Cloud Shell (Bash).
#
#   ./scripts/azure-setup.sh create              # storage + Static Web App + settings + GitHub secret
#   ./scripts/azure-setup.sh domains             # after the www CNAME is in cPanel Zone Editor: attach www.rekunhealth.com
#   ./scripts/azure-setup.sh status              # show the default hostname, DNS record to add, domain status
#   ./scripts/azure-setup.sh admins a@x.com b@y.com  # permanent admins of the staff page (they manage the Team panel)
#   ./scripts/azure-setup.sh invite you@x.com    # fallback: Azure invitation link with the "staff" role
#
# Safe to re-run: every step checks before it creates.
set -euo pipefail

RG="${RG:-rg-rekunhealth-site}"
LOC="${LOC:-centralus}"                 # U.S. region for the site's API and the storage account
SWA="${SWA:-swa-rekunhealth}"
SA="${SA:-strekunhealthsite}"           # storage account name: 3-24 lowercase letters/digits, globally unique
REPO="${REPO:-VeloxMedical/rekunhealth-site}"
SITE="www.rekunhealth.com"
APEX="rekunhealth.com"
NOTIFY_TO="${NOTIFY_TO:-info@rekunhealth.com}"

say() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }

create() {
  say "Resource group $RG ($LOC)"
  az group create -n "$RG" -l "$LOC" -o none

  say "Storage account $SA (private, TLS 1.2, U.S. only)"
  if ! az storage account show -n "$SA" -g "$RG" -o none 2>/dev/null; then
    az storage account create -n "$SA" -g "$RG" -l "$LOC" --sku Standard_LRS --kind StorageV2 \
      --min-tls-version TLS1_2 --https-only true --allow-blob-public-access false -o none
  fi
  CONN=$(az storage account show-connection-string -n "$SA" -g "$RG" --query connectionString -o tsv)
  az storage container create -n onboarding --connection-string "$CONN" --public-access off -o none

  say "Static Web App $SWA (Free plan)"
  if ! az staticwebapp show -n "$SWA" -g "$RG" -o none 2>/dev/null; then
    az staticwebapp create -n "$SWA" -g "$RG" -l "$LOC" --sku Free -o none
  fi

  say "App settings"
  az staticwebapp appsettings set -n "$SWA" -g "$RG" -o none --setting-names \
    "ONBOARDING_STORAGE=$CONN" "SITE_URL=https://$SITE" "NOTIFY_TO=$NOTIFY_TO"

  echo
  read -r -p "Email staff about each new submission through Resend? Paste a Resend API key (or press Enter to skip): " -s RESEND_KEY; echo
  if [ -n "${RESEND_KEY}" ]; then
    read -r -p "Sender address [Rekun Health Systems <onboarding@veloxmedicalcenter.com>]: " FROM
    FROM="${FROM:-Rekun Health Systems <onboarding@veloxmedicalcenter.com>}"
    az staticwebapp appsettings set -n "$SWA" -g "$RG" -o none --setting-names "RESEND_API_KEY=$RESEND_KEY" "NOTIFY_FROM=$FROM"
    echo "Staff alerts on: $FROM -> $NOTIFY_TO"
  fi

  say "Deployment token -> GitHub secret on $REPO"
  TOKEN=$(az staticwebapp secrets list -n "$SWA" -g "$RG" --query properties.apiKey -o tsv)
  if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
    printf '%s' "$TOKEN" | gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN -R "$REPO"
    gh workflow run deploy.yml -R "$REPO" && echo "Deploy started: https://github.com/$REPO/actions"
  else
    echo "GitHub CLI is not signed in. Run 'gh auth login', then re-run this script,"
    echo "or add the secret by hand: GitHub -> $REPO -> Settings -> Secrets and variables -> Actions"
    echo "   Name:  AZURE_STATIC_WEB_APPS_API_TOKEN"
    echo "   Value: run  az staticwebapp secrets list -n $SWA -g $RG --query properties.apiKey -o tsv"
  fi

  status
}

# rekunhealth.com uses Namecheap hosting DNS (cPanel), which has no ALIAS record type, and its email
# (MX) runs on that hosting. So only www moves to Azure; the bare domain stays on the hosting and
# 301-redirects to https://www.rekunhealth.com (cPanel -> Domains -> Redirects).
domains() {
  say "Attach $SITE (needs CNAME www -> default hostname in cPanel Zone Editor)"
  az staticwebapp hostname set -n "$SWA" -g "$RG" --hostname "$SITE" --no-wait -o none || true
  sleep 30
  status
}

status() {
  HOST=$(az staticwebapp show -n "$SWA" -g "$RG" --query defaultHostname -o tsv)
  say "Default hostname"
  echo "$HOST"
  echo
  echo "DNS (Namecheap hosting cPanel -> Zone Editor -> rekunhealth.com):"
  echo "  CNAME   www.rekunhealth.com   $HOST"
  echo "Bare domain: cPanel -> Redirects: permanent (301) $APEX -> https://$SITE/"
  say "Custom domains"
  az staticwebapp hostname list -n "$SWA" -g "$RG" --query "[].{domain:domainName,status:status}" -o table 2>/dev/null || echo "(none yet)"
}

invite() {
  local email="${1:?usage: $0 invite you@example.com}"
  say "Invite $email as staff"
  az staticwebapp users invite -n "$SWA" -g "$RG" --authentication-provider AAD \
    --user-details "$email" --roles staff --domain "$SITE" --invitation-expiration-in-hours 168 \
    --query invitationUrl -o tsv
  echo "Open that link while signed in to the Microsoft account for $email."
}

admins() {
  [ $# -ge 1 ] || { echo "usage: $0 admins you@example.com [more@example.com ...]"; exit 1; }
  local list; list=$(printf '%s\n' "$@" | tr 'A-Z' 'a-z' | paste -sd, -)
  say "Permanent staff-page admins: $list"
  az staticwebapp appsettings set -n "$SWA" -g "$RG" -o none --setting-names "STAFF_ADMINS=$list"
  echo "Done. Sign in at https://$SITE/#submissions with one of these Microsoft accounts and use the Team panel to add others."
}

case "${1:-}" in
  create) create ;;
  domains) domains ;;
  status) status ;;
  invite) shift; invite "$@" ;;
  admins) shift; admins "$@" ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
