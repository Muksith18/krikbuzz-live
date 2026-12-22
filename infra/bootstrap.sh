#!/usr/bin/env bash
# One-time host setup (EC2 user data runs this on first boot). Idempotent.
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update
apt-get install -y docker.io docker-compose-v2 git jq unzip
snap install aws-cli --classic || true
systemctl enable --now docker

# Docker log rotation (5 weeks of uptime must not fill the disk).
cat >/etc/docker/daemon.json <<'JSON'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
JSON
systemctl restart docker

# 2 GB swap as a safety net for the build step.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi
swapon -a || true

# Separate EBS volume for Postgres/Redis data (survives instance replacement via snapshot).
DEV=/dev/nvme1n1
for _ in $(seq 1 60); do [ -b "$DEV" ] && break; sleep 5; done
if [ -b "$DEV" ]; then
  blkid "$DEV" || mkfs.ext4 -L krikbuzz-data "$DEV"
  mkdir -p /data
  grep -q krikbuzz-data /etc/fstab || echo 'LABEL=krikbuzz-data /data ext4 defaults,nofail 0 2' >>/etc/fstab
  mount -a
fi
mkdir -p /data/postgres /data/redis /opt/krikbuzz

if [ ! -d /opt/krikbuzz/repo ]; then
  git clone https://github.com/Muksith18/krikbuzz-live.git /opt/krikbuzz/repo
fi

# Nightly Postgres backup to S3 (bucket name passed in by user data).
if [ -n "${BACKUP_BUCKET:-}" ]; then
  cat >/etc/cron.d/krikbuzz-backup <<CRON
30 21 * * * root docker exec krikbuzz-postgres-1 pg_dump -U krikbuzz krikbuzz | gzip | aws s3 cp - s3://${BACKUP_BUCKET}/pg/\$(date +\%F).sql.gz --region ${AWS_REGION:-ap-south-1}
CRON
fi

bash /opt/krikbuzz/repo/infra/deploy.sh
