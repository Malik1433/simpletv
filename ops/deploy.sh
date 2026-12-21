#!/usr/bin/env bash
# Installed separately on the VPS. No checkout or environment file is replaced.
set -Eeuo pipefail
umask 077
repo=Malik1433/simpletv
state=/var/lib/simpletv-deploy
api="https://api.github.com/repos/$repo"
mode=${1:---check}
self=$(realpath "$0")
if [[ $mode == --install ]]; then
  [[ $EUID == 0 ]]
  for tool in curl jq docker git flock tar systemctl; do command -v "$tool" >/dev/null; done
  docker compose version
  bash "$0" --check
  install -m 700 "$0" /usr/local/sbin/simpletv-deploy
  cat >/etc/systemd/system/simpletv-deploy.service <<'UNIT'
[Unit]
Description=Deploy SimpleTV after successful main CI
After=network-online.target docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/simpletv-deploy --apply
Environment=GIT_TERMINAL_PROMPT=0
TimeoutStartSec=30min
TimeoutStopSec=3min
UNIT
  cat >/etc/systemd/system/simpletv-deploy.timer <<'UNIT'
[Unit]
Description=Check SimpleTV releases

[Timer]
OnActiveSec=1min
OnUnitInactiveSec=5min

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now simpletv-deploy.timer
  exit
fi
[[ $mode == --check || $mode == --apply ]] || exit 64
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || exit 1
get() { curl --fail --silent --show-error --max-time 15 -H 'Cache-Control: no-cache' "$1"; }
head_sha() { get "$api/branches/main" | jq -er '.commit.sha | select(test("^[0-9a-f]{40}$"))'; }
sha=$(head_sha)
if [[ -f "$state/active" && $(cat "$state/active") == "$sha" ]] && [[ $(docker inspect -f '{{.Image}}' simpletv) == "$(docker image inspect -f '{{.Id}}' "simpletv-release:$sha")" ]]; then
  echo "Already at $sha"; exit 0
fi
if [[ -f "$state/failed" && $(cat "$state/failed") == "$sha" ]]; then
  echo "Failed release held for review: $sha"; exit 1
fi
get "$api/actions/workflows/blank.yml/runs?branch=main&event=push&head_sha=$sha&per_page=1" |
  jq -e --arg sha "$sha" --arg repo "$repo" '.workflow_runs[0] |
    .head_sha == $sha and .head_branch == "main" and .event == "push" and
    .head_repository.full_name == $repo and .status == "completed" and .conclusion == "success"' >/dev/null ||
  { echo "No verified green CI for $sha"; exit 1; }
inspect() { docker inspect --format "$1" simpletv; }
project=$(inspect '{{index .Config.Labels "com.docker.compose.project"}}')
dir=$(inspect '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')
file=$(inspect '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
[[ "$dir" == /* && -n "$project" ]]
override="$state/image.yml"
[[ "$file" == "$dir/docker-compose.yml" || "$file" == "$dir/docker-compose.yml,$override" ]] || { echo "Unsupported Compose files"; exit 1; }
file="$dir/docker-compose.yml"
[[ -f "$file" && ! -L "$file" && ! -L "$dir" ]]
for path in "$dir" "$file" "$dir/.env"; do
  [[ ! -L $path ]]
  if [[ -e $path ]]; then
    [[ $(stat -c %u "$path") == 0 ]] && (( (8#$(stat -c %a "$path") & 022) == 0 )) || { echo "Require root-owned config without group/world write"; exit 1; }
  fi
done
[[ $(inspect '{{index .Config.Labels "com.docker.compose.service"}}') == simpletv ]]
[[ $(inspect '{{.State.Running}}') == true ]]
cd "$dir"
compose=(docker compose --project-directory "$dir" -p "$project" -f "$file")
old=$(inspect '{{.Image}}')
volume=$(inspect '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}')
[[ "$volume" == "${project}_simpletv_data" ]] || { echo "Expected persistent SimpleTV data volume missing. Manual migration required."; exit 1; }
space_check() {
  local data available size
  data=$(docker volume inspect -f '{{.Mountpoint}}' "$volume")
  size=$(du -sk "$data" | cut -f1)
  available=$(df -Pk "$state" | awk 'END {print $4}')
  (( available > size + 3145728 )) || { echo "Insufficient backup space"; exit 1; }
}
space_check
# Reject host bind mounts or configuration drift. Never print environment values.
"${compose[@]}" config --format json | jq -e --arg vol "$volume" '
  .volumes.simpletv_data.name == $vol and
  (.services.simpletv.ports | length == 1 and .[0].host_ip == "127.0.0.1" and .[0].target == 7000 and .[0].published == "7000") and
  (.services.simpletv.volumes | length == 1 and .[0].target == "/app/data" and .[0].source == "simpletv_data")' >/dev/null
docker inspect simpletv | jq -e '.[0] | (.Mounts|length)==1 and
  .Mounts[0].Type=="volume" and .HostConfig.PortBindings["7000/tcp"][0].HostIp=="127.0.0.1" and
  .HostConfig.PortBindings["7000/tcp"][0].HostPort=="7000"' >/dev/null
get http://127.0.0.1:7000/health | jq -e '.ok==true' >/dev/null
if [[ "$mode" == --check ]]; then
  get "https://raw.githubusercontent.com/$repo/$sha/ops/deploy.sh" | cmp -s "$self" - || { echo "Updater differs from main"; exit 1; }
  get "https://raw.githubusercontent.com/$repo/$sha/docker-compose.yml" | cmp -s "$file" - || { echo "Compose differs from main"; exit 1; }
fi
echo "Verified CI $sha, project $project, data volume $volume"
[[ "$mode" == --apply ]] || exit 0
tmp=$(mktemp -d "$state/tmp.XXXXXXXX")
release="simpletv-release:$sha"
switch_image() {
  printf 'services:\n  simpletv:\n    image: "%s"\n' "$1" >"$override.new"
  mv "$override.new" "$override"
  "${compose[@]}" -f "$override" up -d --force-recreate --pull never --no-build --no-deps simpletv
}
recover=none
cleanup() {
  result=$?
  trap - EXIT
  set +e
  if [[ $recover != none ]]; then
    echo "$sha" > "$state/failed"
    if [[ $recover == stopped ]]; then
      docker start simpletv || echo "ALERT: original container restart failed" >&2
    else
      echo "Restoring previous image"
      switch_image "simpletv-previous:$sha" || echo "ALERT: image rollback failed" >&2
    fi
    curl -fsS --retry 5 --retry-connrefused --retry-delay 2 --max-time 5 http://127.0.0.1:7000/health |
      jq -e '.ok==true' >/dev/null || echo "ALERT: check previous service manually" >&2
    result=1
  fi
  rm -rf -- "$tmp"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
git clone --quiet --depth 1 --branch main "https://github.com/$repo.git" "$tmp/src"
[[ $(git -C "$tmp/src" rev-parse HEAD) == "$sha" ]]
cmp -s "$file" "$tmp/src/docker-compose.yml" || { echo "Compose file changed. Review manually."; exit 1; }
cmp -s "$self" "$tmp/src/ops/deploy.sh" || { echo "Review and reinstall changed updater"; exit 1; }
docker build --pull --label "org.opencontainers.image.revision=$sha" -t "$release" "$tmp/src"
[[ $(head_sha) == "$sha" && $(inspect '{{.Image}}') == "$old" ]]
space_check
backup=$(mktemp -d "$state/backup-$sha-$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX")
cp -- "$file" "$backup/docker-compose.yml"
if [[ -f .env ]]; then cp -- .env "$backup/.env"; fi
docker tag "$old" "simpletv-previous:$sha"
echo "$old" >"$backup/image-id"
recover=stopped
docker stop --time 20 simpletv >/dev/null
docker cp simpletv:/app/data/. - > "$backup/data.tar"
tar -tf "$backup/data.tar" >/dev/null
recover=switching
switch_image "$release"
for attempt in {1..15}; do
  if get http://127.0.0.1:7000/health | jq -e '.ok==true and .db=="ok"' >/dev/null &&
     get http://127.0.0.1:7000/manifest.json | jq -e '.id=="community.debridcore"' >/dev/null &&
     get http://127.0.0.1:7000/configure | grep -qi 'DebridCore' &&
     [[ $(inspect '{{.Image}}') == "$(docker image inspect -f '{{.Id}}' "$release")" ]]; then
    echo "$sha" >"$state/active.tmp"
    mv "$state/active.tmp" "$state/active"
    recover=none
    echo "Deployed $sha. Backup: $backup"
    exit 0
  fi
  sleep 2
done
exit 1
