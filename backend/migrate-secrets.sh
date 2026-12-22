#!/usr/bin/env bash
# One-time, run in Google Cloud Shell: creates the Secret Manager entries the deploy workflow now fills from
# GitHub secrets, and lets the github-deploy account read and add versions of those entries (only those).
# Safe to run again. It never prints or needs any secret value.
set -euo pipefail
P=cs-poc-0zqkvyxapah85tnxz2byzqa
DEPLOY_SA=github-deploy@$P.iam.gserviceaccount.com
gcloud config set project "$P" >/dev/null
for s in CEREBRAS_API_KEY ANTHROPIC_API_KEY GEMINI_API_KEY STRIPE_WEBHOOK_SECRET OPENAI_ADMIN_KEY \
         ANTHROPIC_ADMIN_KEY CLOUDFLARE_API_TOKEN GOOGLE_SERVICE_ACCOUNT_B64 BUFFER_API_TOKEN; do
  gcloud secrets describe "$s" >/dev/null 2>&1 || gcloud secrets create "$s" --replication-policy=automatic --quiet >/dev/null
  for r in secretAccessor secretVersionAdder; do
    gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$DEPLOY_SA" --role="roles/secretmanager.$r" --quiet >/dev/null
  done
  echo "ready: $s"
done
echo "Done. The next backend deploy copies the values from GitHub secrets into these entries."
