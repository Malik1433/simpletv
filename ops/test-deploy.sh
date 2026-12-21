#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export sha=1111111111111111111111111111111111111111
mkdir "$fixture"/{bin,data,app}
cp docker-compose.yml "$fixture/app/"
echo sample >"$fixture/data/test"
sed -e "s|^state=.*|state=$fixture/state|" -e 's/stat -c %u "$path"/echo 0/' ops/deploy.sh >"$fixture/deploy"
cd "$fixture"
cat >bin/mock <<'MOCK'
#!/usr/bin/env bash
set -eu
cd "$fixture"
echo "$0 $*" >>events
case "${0##*/} $*" in
  curl*ops/deploy.sh) cat deploy;;
  curl*docker-compose.yml) cat app/docker-compose.yml;;
  curl*branches/main) echo '{"commit":{"sha":"'$sha'"}}';;
  curl*actions/*) echo '{"workflow_runs":[{"head_sha":"'$sha'","head_repository":{"full_name":"Malik1433/simpletv"},"head_branch":"main","event":"push","status":"completed","conclusion":"'$scenario'"}]}';;
  curl*/health) echo '{"ok":true,"db":"ok"}';;
  curl*/manifest.json) echo '{"id":"community.debridcore"}';;
  curl*/configure) [[ ! -e bad ]] && echo DebridCore || echo wrong;;
  git\ clone*) dest=${!#}; mkdir -p "$dest/ops"; cp deploy "$dest/ops/deploy.sh"; cp app/docker-compose.yml "$dest/";;
  git*rev-parse*) echo "$sha";;
  docker*working_dir*) echo "$fixture/app";;
  docker*config_files*) echo "$fixture/app/docker-compose.yml";;
  docker*project*) if [[ $* == inspect* ]]; then echo demo; elif [[ $* == *"config --format"* ]]; then
    echo '{"volumes":{"simpletv_data":{"name":"demo_simpletv_data"}},"services":{"simpletv":{"ports":[{"host_ip":"127.0.0.1","target":7000,"published":"7000"}],"volumes":[{"source":"simpletv_data","target":"/app/data"}]}}}'
    else cp state/image.yml selected; fi;;
  docker*compose.service*) echo simpletv;;
  docker*Running*) echo true;;
  docker*Mounts*) echo demo_simpletv_data;;
  docker*Mountpoint*) echo "$fixture/data";;
  docker*Image*) if grep -qs simpletv-release selected; then echo new; else echo old; fi;;
  docker\ image*) echo new;;
  "docker inspect simpletv") echo '[{"Mounts":[{"Type":"volume"}],"HostConfig":{"PortBindings":{"7000/tcp":[{"HostIp":"127.0.0.1","HostPort":"7000"}]}}}]';;
  docker\ cp*) [[ ! -f broken ]] && tar -cf - -C data .;;
  docker\ build*|docker\ tag*|docker\ stop*|docker\ start*|sleep*) ;;
  df*) echo 'x x x 99999999 x x';;
  *) echo "Unexpected: $*" >&2; exit 2;;
esac
MOCK
chmod +x bin/mock
for name in git docker curl sleep df; do ln -s mock "bin/$name"; done
export PATH="$fixture/bin:$PATH"
export scenario=failure
if bash deploy --apply; then exit 1; fi
if grep -q 'docker stop' events; then exit 1; fi
export scenario=success
bash deploy --check
if grep -q 'docker build' events; then exit 1; fi
touch broken
if bash deploy --apply; then exit 1; fi
grep -q 'docker start simpletv' events
rm broken state/failed
touch bad
if bash deploy --apply; then exit 1; fi
grep -q simpletv-previous selected
[[ $(cat state/failed) == "$sha" ]]
if bash deploy --apply; then exit 1; fi
rm bad state/failed
bash deploy --apply
grep -q simpletv-release selected
[[ $(cat state/active) == "$sha" ]]
bash deploy --apply
[[ $(grep -c 'docker stop' events) == 3 ]]
tar -xOf "$(find state -name data.tar -size +0c | head -1)" ./test | grep -q sample
