# Optional SimpleTV updates on a single Docker Compose host

The VPS polls GitHub every five minutes. It accepts a successful push run of the existing CI workflow for the exact public main commit. No SSH key or GitHub token is stored. Protect main and review changes to CI, Dockerfile and dependencies before enabling. Anyone able to change main can ship code with access to application data.

## First install

After merging and passing CI, use a reviewed checkout on the host. Run as root on Linux with systemd, Docker Compose v2, curl, jq, git, Bash, GNU coreutils, tar and flock. The existing container must be running with the repository docker-compose.yml, root-owned config, localhost port 7000 and the named data volume. A different layout requires manual review and possibly data migration. Never remove the old container to bypass these checks.

    bash ops/deploy.sh --check
    bash ops/deploy.sh --install
    systemctl status simpletv-deploy.timer
    journalctl -u simpletv-deploy.service -n 50

Install repeats the checks and starts polling after one minute. Builds happen on the host. The service stops briefly for a consistent data copy and replacement. The updater does not replace the live checkout, Caddy or .env. To manage the container manually, include the override file after docker-compose.yml with -f /var/lib/simpletv-deploy/image.yml. Running a plain Compose rebuild can revert to stale code. Updater or Compose changes require manual review and reinstallation.

## Recovery

Disable polling with systemctl disable --now simpletv-deploy.timer and check the service has finished. The updater attempts image rollback on failed post-start checks. It holds a failed SHA in /var/lib/simpletv-deploy/failed. Review logs and fix the cause before retrying. Backups in /var/lib/simpletv-deploy/backup-* contain private data, config and the previous image ID. Protect them, copy off-host securely and monitor disk usage. Images and backups accumulate. Remove obsolete copies after validating recovery.

Database rollback is manual. For incompatible migrations, stop the app, preserve the current volume, restore data.tar into a separate empty volume, validate with the previous image and switch volumes under supervision. Never overwrite newer data automatically. A crash or power loss during replacement can require manual recovery.

Run bash ops/test-deploy.sh for an isolated simulation with mocked GitHub and Docker. Validate on a staging host before enabling production updates.

## PM2 alternative for an existing Ubuntu x86_64 installation

Use only one updater. The PM2 option targets a single fork-mode process named simpletv using server/index.js from /opt/simpletv under pm2-root. It checks the original tracked files against commit 48ac090 and recognizes the existing locally regenerated web lockfile by its observed short ID. It uses the repository lockfile in a fresh build. The local lockfile stays in the original snapshot.

Run the reviewed script from a root-owned location with python3 and --stage FULL_COMMIT_SHA to test only. It needs Git, npm on the system PATH, a working root PM2 session, private temporary storage under /var/tmp, internet access to GitHub and npm, and at least 3 GiB free under /opt. Builds run as UID 65534 without production settings. Node 22 comes from node-linux-x64@22 and is isolated from the host Node installation. Smoke checks use loopback and an in-memory database. Stage never activates production. It cannot verify live provider credentials or playback.

Before activation, check Nginx proxies to the application rather than serving files inside the old checkout, check root PM2 startup, back up external secrets, protect main and review changes to CI, deploy scripts and dependencies. Test PM2 signal forwarding on staging. Only after merge and successful main CI, running python3 ops/pm2-release.py --install as root creates the simpletv-run system account if needed, installs a systemd timer and authorizes future successful main builds. The updater refuses changes to its own code until reviewed and reinstalled.

During activation only simpletv is stopped. Data and .env are copied while offline. Directory exchange preserves the original checkout under /opt/.simpletv-releases. The PM2 entry point becomes a signal-forwarding launcher, with application files under release and a separate Node runtime under the live directory. PM2 memory reporting can show the launcher alone. New service health failures trigger an exchange back to the original snapshot. Writes received during the check remain in the failed snapshot. Preserve both before manual recovery. A host crash can require manual recovery.

Inspect journalctl -u simpletv-pm2-release.service and disable future polling with systemctl disable --now simpletv-pm2-release.timer. Wait for any active service before manual changes. Review held failed revisions before clearing markers. Monitor storage and remove only verified obsolete snapshots. This updater never calls pm2 save, restarts unrelated apps or changes Nginx.

### Search checks in 1.1.0

Run `node ops/benchmark-search.mjs` after installing the server dependencies on Node 22 or later. This exercises 20 synthetic cold and 20 warm requests in groups of five. Each must return all six expected filenames. The p95 limits are 2000 ms cold and 500 ms warm. No keys or live provider requests are used. Compare live `/metrics` latencyMs entries for stream.cold, stream.stale and stream.warm separately. These exclude client DNS and TLS time.

The SQLite title_index stores public matching fields for six hours for movies and five minutes for series. During metadata outages a movie can reuse metadata up to 24 hours old. Series require fresh metadata. Existing public source refreshes populate this index. The index is trimmed to 5000 entries every 64 writes. Private library results stay out of SQLite.

When global TorBox DNS fails, a warm public snapshot with confirmed matching files can return before the account library finishes. These partial responses use private, no-store. Empty snapshots, unresolved files, custom sorting and missing language-first preferences wait for the full check. A NO_VIDEO response suppresses the failed hash for that account and content ID for ten minutes in memory. Transient errors do not trigger suppression.

For standard TorBox searches on a cold public index, 1450 ms is the public discovery budget (at least 650 ms after metadata arrives). Late sources still populate the index. Partial responses carry X-SimpleTV-Partial and are not client-cacheable. A pending empty response includes Retry-After (2 seconds). Clients may need a manual retry. Check stream.partial_empty and stream.partial_links separately from completed results. The budget excludes final file validation and does not cancel private sources.

### Optional audio tags in 1.2.0

In Advanced settings, choose TorBox, enable Disable Uncached Content and turn on Check audio and subtitle tags on playback. This setting defaults to off. A GET resolve for an identified cached video can trigger one separate, best-effort 256 KiB range read of its TorBox CDN link. HEAD, browse requests, and uncached mode do not initiate reads. Only HTTPS TorBox CDN hosts are allowed. Redirects and full responses are refused. There are at most three concurrent reads, with a 3.5 second timeout. An IP-bound URL may refuse the server. Playback does not wait.

On later searches, a complete Matroska track table or MP4 movie box in that prefix supplies language tags for the selected file. Container tags can be absent or mislabeled. This is not speech recognition. Release names remain estimates when no table can be read. The default display separates tags and subtitles. Custom templates retain their own layout. Account-scoped results expire after six hours in memory. No CDN links or video data are saved by this feature. Inspect tracks.read and tracks.unavailable in /metrics.

TorBox cached-only lists hide unknown cache state on provider outages. Large stream lists use gzip when negotiated. See stream.gzip and stream.unconfirmed_hidden.
