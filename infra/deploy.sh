#!/usr/bin/env bash
# Zero-downtime deploy on the EC2 host (run via SSM by scripts/deploy.ps1, or by bootstrap.sh).
#  1. pull the latest main
#  2. render secrets from SSM
#  3. build the new image while the old containers keep serving
#  4. restart the FOLLOWER replica first, wait until healthy, then the LEADER
#     (the leader releases the simulator lock on SIGTERM, so the follower takes
#      over within ~100 ms and no ball is late)
set -euo pipefail
REPO=/opt/krikbuzz/repo
cd "$REPO"
git pull --ff-only
bash infra/render-env.sh
COMPOSE=(docker compose -f infra/docker-compose.yml --env-file /opt/krikbuzz/app.env)

"${COMPOSE[@]}" build app-1
"${COMPOSE[@]}" up -d postgres redis

is_leader() {
  "${COMPOSE[@]}" exec -T "$1" node -e \
    "fetch('http://127.0.0.1:8080/api/status').then(r=>r.json()).then(j=>console.log(j.simulators.some(s=>s.matchId==='demo'&&s.leader)?'yes':'no')).catch(()=>console.log('no'))" \
    2>/dev/null || echo no
}

wait_healthy() {
  for _ in $(seq 1 60); do
    state=$(docker inspect -f '{{.State.Health.Status}}' "krikbuzz-$1-1" 2>/dev/null || echo starting)
    [ "$state" = "healthy" ] && return 0
    sleep 2
  done
  echo "$1 did not become healthy" >&2
  return 1
}

order=(app-2 app-1)
if [ "$(is_leader app-2)" = "yes" ]; then order=(app-1 app-2); fi

for svc in "${order[@]}"; do
  echo "restarting $svc"
  "${COMPOSE[@]}" up -d --no-deps --force-recreate "$svc"
  wait_healthy "$svc"
done

"${COMPOSE[@]}" up -d caddy
docker image prune -f >/dev/null
echo "deploy complete: $(git rev-parse --short HEAD)"
