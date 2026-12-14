# RWAbit on Docker Compose

Use one Linux host with Docker Engine, BuildKit and [Compose 2.30 or later](https://docs.docker.com/reference/compose-file/services/#format). Run the shell examples from the reviewed checkout in Bash. Only Caddy faces the internet. Use the existing [VM, firewall and Caddy guidance](DEPLOYMENT.md#5-install-https-reverse-proxy-and-hostname). Disable any equivalent systemd app units before switching supervisors.

The web service binds to host loopback on port 3000. The optional worker has no published ports. Each runs as UID 1000 with a read-only root filesystem, a separate network, bounded temporary storage, a 1 GiB memory limit and rotated logs. Supabase remains external. PostgreSQL holds the lease, quotas, schedules, history and caches across container replacement. Neither image runs migrations at startup.

## Build and smoke-test without production access

Use a fresh shell. The following settings select empty example credentials and a disposable project. The public CA is needed only for the runtime mount. Set its path to a readable public CA file if the local project certificate is absent. Never use a private key here.

```bash
export RWABIT_WEB_ENV_FILE=./deploy/.env.web.example
export RWABIT_WORKER_ENV_FILE=./deploy/.env.worker.example
export RWABIT_CA_FILE="$PWD/certs/supabase-prod-ca-2021.crt"
export RWABIT_IMAGE_TAG=local-check RWABIT_PORT=43871
check() { docker compose --env-file /dev/null -p rwabit-local-check "$@"; }
check --profile worker config --quiet
check --profile worker build
docker run --rm --network none --read-only rwabit-worker:local-check node --check worker.cjs
check up -d --no-build web
check ps
curl -fsS --retry 4 --retry-connrefused --max-time 5 http://127.0.0.1:43871/ -o /dev/null
curl -fsS --max-time 5 http://127.0.0.1:43871/brand/rwabit-mark.svg -o /dev/null
curl -sS --max-time 5 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:43871/api/health
check down
```

With blank database settings the web shell should load and health should return 503. Close this shell after the check. The production readiness check requires HTTP success **and** JSON status `available`. A reachable site with `awaiting_coverage` fails readiness. Docker reports unhealthy status without restarting a running process solely for a failed probe.

Both targets share the digest-pinned Node 24 base and the lockfile installation. The web build emits the standalone Next.js server, static chunks and public assets. The worker build bundles the TypeScript entry points with the lockfile's esbuild binary. Both compilation steps run without network access. Local npm commands retain their existing behavior. Review the image digest with Node security updates and rebuild both targets when changing it.

## Prepare the host

Run the following only on an approved host. Create the files once, without overwriting existing secrets. Use a fresh project CA downloaded from Supabase as described in [database configuration](DEPLOYMENT.md#4-configure-server-only-environment).

```bash
sudo install -d -m 0700 /etc/rwabit
sudo test -e /etc/rwabit/web.env || sudo install -m 0600 deploy/.env.web.example /etc/rwabit/web.env
sudo test -e /etc/rwabit/worker.env || sudo install -m 0600 deploy/.env.worker.example /etc/rwabit/worker.env
sudo install -m 0644 ~/supabase.crt /etc/rwabit/supabase-prod-ca-2021.crt
sudoedit /etc/rwabit/web.env /etc/rwabit/worker.env
```

- Compose reads raw, unquoted `NAME=value` lines. Use a single percent-encoded Session pooler `DATABASE_URL` on port 5432 and the independently verified `RWABIT_PROJECT_REF` in each file. Use separate least-privilege roles per the deployment guide. The web role needs its existing egress counter grants. The public CA is mounted read-only at `/run/secrets/supabase_ca`. Leave TLS verification enabled.
- Keep provider keys, billing settings and `INGEST_ENABLED` in the worker file alone. Omit migration credentials and developer configuration. Only set web `TRUST_PROXY=true` after verifying that Caddy replaces X-Real-IP. Use the existing proxy target `127.0.0.1:3000`.
- Both examples enable the three existing TradFi gates for the owner-confirmed Alpaca public display. Before use, check that the intended audience, displayed differences and retained history fall within the grant. If outside scope, set all three flags false in both files and omit the Alpaca keys. No further distribution rights are assumed.
- Restrict Docker daemon access to trusted administrators. Runtime environment values are visible to daemon administrators. Keep the environment files outside Git. Avoid printing rendered Compose configuration or inspecting full container environments.

## Release, monitor and roll back

Use a fresh shell with no local smoke-test overrides. Use a unique immutable release tag for each approved clean checkout. The following uses the Git revision. Compose reads only the two runtime files. BuildKit receives allowlisted source inputs and no runtime credentials.

```bash
revision=$(git rev-parse --verify HEAD)
dc() { sudo env RWABIT_IMAGE_TAG="$revision" docker compose --env-file /dev/null -p rwabit "$@"; }
dc --profile worker config --quiet
dc --profile worker build
sudo env RWABIT_IMAGE_TAG="$revision" RWABIT_WORKER_ENV_FILE=/etc/rwabit/web.env \
  docker compose --env-file /dev/null -p rwabit run --rm --no-deps -T worker node db.cjs check
dc run --rm --no-deps -T worker node db.cjs check
```

Both commands override the worker entry command with read-only checks. Require the expected project, no unrelated objects and ready coverage from each role. Stop on failure. After deployment approval, start web and verify readiness before opening Caddy.

```bash
dc up -d --no-build --wait --wait-timeout 120 web
dc ps
curl -fsS --max-time 10 http://127.0.0.1:3000/api/health
```

The [worker profile](https://docs.docker.com/compose/how-tos/profiles/) is opt-in. Explicitly targeting the worker also activates it. Even with `INGEST_ENABLED=false`, starting its default command runs retention and can write to PostgreSQL. Obtain operational approval first. Confirm no other worker holds the lease. Continuous ingestion requires separate approval and the [release checks](DEPLOYMENT.md#7-validate-the-release-before-continuous-operation), including the current billing window, baseline, expiry, RPM cap, 450,000 ceiling, 50,000 protected reserve and 30,000 service allocation. Only then set `INGEST_ENABLED=true` in the worker file.

```bash
# Start or recreate only the authorized worker
dc --profile worker up -d --no-build --force-recreate worker
dc --profile worker ps
dc run --rm --no-deps -T worker node db.cjs status
dc --profile worker logs --tail 50 worker
# To pause the worker and check lease release
dc --profile worker stop worker
dc run --rm --no-deps -T worker node db.cjs status
```

Check heartbeat, overdue work, failures, provider usage, lease release and pending claims. Allow 90 seconds for worker shutdown. Only one worker should run. Omitting its profile on subsequent web commands leaves an existing worker running. Use an explicit stop to pause it. For a full shutdown use `dc --profile worker down`.

For updates retain both previous images and the prior configuration securely. Build a new tag, repeat identity checks, stop the old worker and verify lease release. Recreate web and wait for readiness before resuming an authorized worker. Recreate affected containers after environment or CA changes using `up --force-recreate`. A restart alone retains old environment values. To roll back, restore the previous compatible configuration and Compose file, set `revision` to the previous local image tag and repeat the same startup commands with `--no-build`. Preserve the database and current quota ledger throughout.
