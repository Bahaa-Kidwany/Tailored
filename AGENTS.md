# Tailored Workspace Instructions

## Deployed Website
- **Production URL**: `https://tailored-job.com`
- Always use `https://tailored-job.com` when testing or referencing the live deployed version of Tailored.

## VPS Deployment
- **SSH**: `ssh root@169.58.140.251`
- **App Directory**: `/opt/tailored`
- **Deploy Command**: `cd /opt/tailored && git pull origin main && bash infra/scripts/deploy_vps.sh`
