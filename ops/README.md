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
