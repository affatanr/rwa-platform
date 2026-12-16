# Production deployment on one VM

**Northflank · 16 December 2026** — Keep the worker paused. Follow the [Northflank egress release gates](EGRESS.md#northflank-rollout-gates) before any approved rollout. Deployment and live ingestion require separate approval. The following VM instructions describe the alternative self-hosted setup.

## Release gate · 14 December 2026

**Continuous production ingestion still requires separate approval.** The project owner confirmed Alpaca permission for public display in RWAbit. Keep the existing TradFi gates and restrict use to the authorized scope. The private verification produced simultaneous Exchange, Cross-Issuer and TradFi results (110 / 16 / 141 at 16:26:36 UTC). The single authorized run ended normally, released its lock and left zero claimed assets. It used 133 CoinGecko credits and 74 Alpaca worker calls. Its approval is exhausted.

For container deployment follow the [Docker Compose runbook](DOCKER.md). It uses the same external Supabase database and host Caddy listener. Choose one supervisor per service. Never run the systemd worker alongside its Compose counterpart.

The worker reached 4.80 recurring successes/min against a final scheduled 15.34/min. A corrected replay fits 4.41/min by extending COLD while preserving HOT/WARM targets. Isolated PostgreSQL replay confirmed the planner persists this schedule without postponing existing deadlines. A separate local rate-limit test admitted 185 historical and five current starts in a simulated minute. Sustained throughput still requires measurement on the target VM. WSL needed a private Windows VPN transport during verification. Do not copy that helper, local environment, captures or diagnostics onto the VM. Use direct verified TLS from the host. A VM has not been provisioned or tested.

This guide describes a low-cost public deployment with the Next.js app and the long-running worker as separate `systemd` services on one Ubuntu ARM VM. The closest credible sustained-free host currently available is Oracle Cloud Infrastructure (OCI) Always Free Ampere A1 in the tenancy's home region. It is not a service guarantee: free capacity can be unavailable, and OCI may reclaim a VM it classifies as idle. A paid VM or another continuously running host is the reliable alternative if uninterrupted availability is required. See OCI's [Always Free resources and idle compute reclamation policy](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) and [Free Tier terms and trial details](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm).

OCI's present Always Free A1 allowance is up to 2 OCPUs, 12 GB RAM, and 200 GB total block storage in the home region. Choose only resources marked **Always Free Eligible**. The free-trial credits expire; do not provision resources that need those credits or upgrade to a paid account for this guide. Capacity errors are possible. Oracle may reclaim an Always Free compute instance if, over seven days, the 95th percentile of CPU use is below 20%, network use is below 20%, and A1 memory use is below 20%. A low-traffic app can therefore be reclaimed. Back up code and configuration outside the VM; the Supabase database remains the shared persistent state.

## 1. Create the VM and network access

1. Register at [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/). Account verification may require a phone number and payment card. Select the home region carefully: the Always Free compute allowance applies there. Do not upgrade to Pay As You Go for this setup.
2. In OCI Console, create a VM using an Ubuntu **ARM/aarch64** image and the `VM.Standard.A1.Flex` shape; set 2 OCPUs and 12 GB memory or a smaller allocation if the console indicates that is needed to remain within Always Free. Keep boot and block volumes within the 200 GB total allowance. Follow [Oracle's Linux VM launch guide](https://docs.oracle.com/en-us/iaas/Content/Compute/tutorials/first-linux-instance/overview.htm).
3. Assign a public IPv4 address. In the subnet security list or the instance's Network Security Group, permit inbound TCP 22 only from your current public IP, and TCP 80 and 443 from `0.0.0.0/0`. Do not expose ports 3000, 5432, or worker/debug ports. Ensure the subnet has an internet gateway and route. Restrict SSH source if your IP changes.
4. Connect using the private SSH key selected at VM creation:

   ```sh
   ssh -i ~/.ssh/oci_rwabit ubuntu@VM_PUBLIC_IP
   ```

   Replace `VM_PUBLIC_IP` with the address from OCI. Keep the private key local and protected.

## 2. Harden and prepare Ubuntu

Update packages, install only required utilities, create an unprivileged service account, and configure the host firewall. Apply the same ports at both the OCI network layer and Ubuntu's firewall:

```sh
sudo apt update
sudo apt full-upgrade -y
sudo apt install -y ca-certificates curl git xz-utils ufw
sudo adduser --system --group --home /srv/rwabit rwabit
sudo adduser --system --ingroup rwabit --no-create-home rwabit-web
sudo adduser --system --ingroup rwabit --no-create-home rwabit-worker
sudo chmod 0711 /srv/rwabit
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from YOUR_PUBLIC_IP to any port 22 proto tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

If the administrator's address changes, add the new SSH allow rule before removing the old one. Keep the existing SSH session open while confirming a second session works. Once key-based login is confirmed, disable SSH password and root login using an `/etc/ssh/sshd_config.d/` drop-in (`PasswordAuthentication no`, `PermitRootLogin no`), run `sudo sshd -t`, then `sudo systemctl reload ssh`. Retain OCI console access for recovery. Enable unattended security updates using Ubuntu's [automatic updates guidance](https://ubuntu.com/server/docs/how-to/software/automatic-updates).

## 3. Install the repository and supported Node.js

The repository requires Node `>=24.23.0 <25` and npm `>=11 <12`. Install the latest patched Node 24 LTS ARM64 binary from [nodejs.org](https://nodejs.org/en/download); the example pins the currently available `24.24.0`, which is above the repo minimum. Check Node's download page for a newer 24.x patch and update `NODE_VERSION` before installation if needed.

```sh
NODE_VERSION=24.24.0
cd /tmp
curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.xz"
curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
grep " node-v${NODE_VERSION}-linux-arm64.tar.xz$" "SHASUMS256.txt" | sha256sum -c -
sudo mkdir -p /opt/node-v${NODE_VERSION}
sudo tar -xJf "node-v${NODE_VERSION}-linux-arm64.tar.xz" --strip-components=1 -C "/opt/node-v${NODE_VERSION}"
sudo ln -sfn "/opt/node-v${NODE_VERSION}" /opt/node
export PATH="/opt/node/bin:$PATH"
node --version
npm --version
```

After release approval, substitute the reviewed repository URL and immutable release tag or commit for the placeholders below. The local v0.4 working tree is not available from a clone until published by its owner.

```sh
sudo install -d -o rwabit -g rwabit -m 0755 /srv/rwabit/app
sudo -u rwabit git clone REPOSITORY_GIT_URL /srv/rwabit/app
cd /srv/rwabit/app
sudo -u rwabit git checkout --detach APPROVED_RELEASE_REF
sudo -u rwabit env PATH="/opt/node/bin:/usr/bin:/bin" npm ci
sudo -u rwabit env PATH="/opt/node/bin:/usr/bin:/bin" npm run build
sudo install -d -o rwabit-web -g rwabit -m 0750 /srv/rwabit/app/.next/cache
sudo chown -R rwabit-web:rwabit /srv/rwabit/app/.next/cache
```

`npm ci` uses the committed lockfile. Build on the VM's ARM architecture so platform-specific Next.js packages match the host.

## 4. Configure server-only environment

Create separate root-managed environment files outside the repository. Edit them with `sudoedit`; never paste secrets into shell commands, Git, a browser variable, or a public issue. Do not copy a developer's `.env` wholesale. Start with the names and defaults in [`.env.example`](../.env.example), and obtain fresh credentials from their owners.

```sh
sudo install -d -o root -g root -m 0700 /etc/rwabit
sudo touch /etc/rwabit/{web,worker}.env
sudo chmod 0600 /etc/rwabit/{web,worker}.env
sudoedit /etc/rwabit/web.env /etc/rwabit/worker.env
```

systemd reads these files before dropping privileges. Use one literal `NAME=value` per line, with no shell expansions. Both files need the verified project reference, appropriate database connection and TradFi flags. Only the worker gets provider keys, quota limits and retention settings. Only web needs Solana RPC and proxy settings. Keep migration credentials out of both files. Use separate roles. Web reads the verified views and their underlying tables and needs restricted access to record its egress counters in `rwabit.control`. Worker needs operational writes to the private schema. Never grant either role schema ownership or privileges to public Supabase clients. Check the dedicated project in the [Supabase dashboard](https://supabase.com/dashboard).

Use the following settings.

| Variable | Production configuration |
|---|---|
| `DATABASE_URL` | Exact Supabase **Session pooler** connection string from Dashboard → Connect, port 5432. This works from IPv4-only hosts. Keep the supplied hostname and username; never construct the pooler hostname. |
| `WORKER_DATABASE_URL` | Optional separate least-privilege worker connection; otherwise the worker uses `DATABASE_URL`. |
| `DATABASE_MIGRATION_URL` | Optional separate migration connection, only when an approved migration is being applied. Do not run migrations as part of ordinary deployment. |
| `RWABIT_PROJECT_REF` | Required on the VM. Set the exact dedicated project reference because the local MCP file is absent. |
| `DATABASE_CA_FILE` | Set `/etc/rwabit-ca/supabase.crt` for both services. Git ignores the local `certs/` directory. |
| `SOLANA_RPC_URL` | A permitted RPC endpoint, if replacing the public default; its provider may impose its own quotas. |
| `INGEST_ENABLED` | Keep `false`. This guide does not authorize upstream ingestion. |
| `COINGECKO_PRO_API_KEY` and budget settings | Worker/server only. Populate only from the approved account and verified remaining quota, rate limit and expiry. Do not guess account values. With ingestion disabled, the worker must not make market-data calls. |
| `TRUST_PROXY` | Default to `false`. Set `true` on web only after verifying the loopback binding and Caddy header replacement below. Otherwise all callers share a local rate bucket. |
| `TRADFI_ENABLED`, `TRADFI_DISPLAY_APPROVED`, `TRADFI_REDISTRIBUTION_CONFIRMED` | Set all three to `true` in both services for the approved RWAbit display after checking the [existing derived data and retention scope](MARKET-DATA.md#tradfi-v04). Disable all three if the intended use falls outside the grant. |
| `ALPACA_API_KEY`, `ALPACA_API_SECRET` | Worker only. Use the authorized [Alpaca paper account](https://app.alpaca.markets/signup) for the matching calendar and instruments. |

Supabase Free's direct database connection is IPv6-only unless the project has the paid IPv4 add-on. The shared Session pooler is IPv4 and supports session behavior; it is suitable for this persistent VM and worker. Use the exact project-provided connection details. See [Supabase connection modes and IP support](https://supabase.com/docs/guides/database/connecting-to-postgres). Never use a `NEXT_PUBLIC_` database or provider credential. Confirm TLS verification, connection grants, and the least-privilege role before starting services.

Download the project CA from [Supabase Database Settings → SSL Configuration](https://supabase.com/docs/guides/platform/ssl-enforcement). Transfer the public certificate to the VM as `~/supabase.crt`. Install it outside the private environment directory so both runtime users can read it. Keep TLS and hostname validation enabled.

```sh
sudo install -d -o root -g rwabit -m 0750 /etc/rwabit-ca
sudo install -o root -g rwabit -m 0640 ~/supabase.crt /etc/rwabit-ca/supabase.crt
sudo -u rwabit-web test -r /etc/rwabit-ca/supabase.crt
sudo -u rwabit-worker test -r /etc/rwabit-ca/supabase.crt
```

Check outbound connectivity on the VM before enabling any feed. A nonzero HTTP status verifies transport only. A local VPN says nothing about the VM's network or API permissions.

```sh
for host in pro-api.coingecko.com www.nasdaqtrader.com data.alpaca.markets paper-api.alpaca.markets; do
  curl -q --retry 0 --connect-timeout 5 --max-time 10 -sS -o /dev/null -w "$host HTTP=%{http_code} TCP=%{time_connect} TLS=%{time_appconnect}\n" "https://$host/"
done
```

Check the database using the read-only command, without printing the connection string.

```sh
cd /srv/rwabit/app
sudo systemd-run --wait --pipe --collect --uid=rwabit-web --working-directory=/srv/rwabit/app \
  -p EnvironmentFile=/etc/rwabit/web.env -E PATH=/opt/node/bin:/usr/bin:/bin /opt/node/bin/npm run db:check
sudo systemd-run --wait --pipe --collect --uid=rwabit-worker --working-directory=/srv/rwabit/app \
  -p EnvironmentFile=/etc/rwabit/worker.env -E PATH=/opt/node/bin:/usr/bin:/bin /opt/node/bin/npm run db:check
```

Verify the project reference independently. Require a successful read-only identity check, no unrelated objects and ready coverage. Use the worker connection as DATABASE_URL in worker.env so diagnostics and the service target the same database. v0.4 requires no new migration on v0.3. Only apply reviewed additive migrations to the designated RWAbit database under the repository's existing approval process. Never use schema push/reset commands or point integration tests at production. See [`docs/SUPABASE.md`](SUPABASE.md).

## 5. Install HTTPS reverse proxy and hostname

You need a hostname whose DNS resolves to the VM's public IP. A free option is a [DuckDNS](https://www.duckdns.org/) subdomain; create one and set its A record to the VM address. DuckDNS is a third-party free dynamic DNS service, not an OCI or uptime guarantee. If using an OCI reserved public IP, a static A record is usually sufficient; after replacing the VM, update DNS. A domain you control is preferable for a public launch.

Install Caddy from its official Ubuntu package repository, following the [Caddy installation guide](https://caddyserver.com/docs/install#debian-ubuntu-raspbian):

```sh
sudo apt install --yes debian-keyring debian-archive-keyring apt-transport-https curl gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install caddy
```

Configure Caddy to proxy only to the local Next.js listener, replacing `rwabit.example.duckdns.org` with the real hostname:

```sh
sudo tee /etc/caddy/Caddyfile >/dev/null <<'EOF'
rwabit.example.duckdns.org {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Real-IP {remote_host}
    }
}
EOF
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
```

Caddy obtains and renews a publicly trusted certificate automatically when public DNS points to this VM and inbound ports 80 and 443 reach it. Do not repeatedly test against production certificate endpoints while DNS or firewall setup is broken. See [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https) and its [reverse proxy guide](https://caddyserver.com/docs/quick-starts/reverse-proxy). Caddy's data directory contains certificate material; keep it on persistent disk and do not delete it during updates.

## 6. Run web and worker as separate systemd services

Use `sudoedit /etc/systemd/system/rwabit-web.service` to save this unit.

```ini
[Unit]
Description=RWAbit Next.js web application
After=network-online.target
Wants=network-online.target

[Service]
Type=exec
User=rwabit-web
Group=rwabit
WorkingDirectory=/srv/rwabit/app
EnvironmentFile=/etc/rwabit/web.env
Environment=PATH=/opt/node/bin:/usr/bin:/bin
Environment=NODE_ENV=production
ExecStart=/opt/node/bin/node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3000
Restart=on-failure
RestartSec=5s
TimeoutStopSec=30s
UMask=0027
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Save the worker with `sudoedit /etc/systemd/system/rwabit-worker.service`. Keep the build dependencies installed because the worker loads `tsx`.

```ini
[Unit]
Description=RWAbit background worker
After=network-online.target
Wants=network-online.target

[Service]
Type=exec
User=rwabit-worker
Group=rwabit
WorkingDirectory=/srv/rwabit/app
EnvironmentFile=/etc/rwabit/worker.env
Environment=PATH=/opt/node/bin:/usr/bin:/bin
Environment=NODE_ENV=production
ExecStart=/opt/node/bin/node --import tsx scripts/worker.ts
Restart=on-failure
RestartSec=10s
TimeoutStopSec=60s
UMask=0027
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

The worker is a distinct process and will recover after a VM restart; systemd also restarts it after an unexpected exit. With `INGEST_ENABLED=false`, it performs scheduled, bounded database maintenance only, including retention cleanup. Do not change that flag without separate approval and a completed quota, database, provider-rights, and operating review.

After deployment approval, load the units and start the web service. Keep the worker disabled until operational writes and maintenance have been approved. The last three commands require that separate approval.

```sh
sudo systemd-analyze verify /etc/systemd/system/rwabit-{web,worker}.service
sudo systemctl daemon-reload
sudo systemctl enable --now rwabit-web.service
sudo systemctl status rwabit-web.service --no-pager
curl -fsS --max-time 10 http://127.0.0.1:3000/api/health
# Only with operational approval and INGEST_ENABLED=false
sudo systemctl enable rwabit-worker.service
sudo systemctl start rwabit-worker.service
sudo systemctl status rwabit-web.service rwabit-worker.service --no-pager
```

The Next.js listener binds only to loopback; only Caddy is public. Next.js recommends a reverse proxy for self-hosting; see [Next.js self-hosting](https://nextjs.org/docs/app/guides/self-hosting). systemd supervises each foreground process independently; logs go to journald. See [`systemd.service`](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html).

## 7. Validate the release before continuous operation

Keep the site private for a TradFi test. Stop public web access before enabling any private-only flags. Use an SSH tunnel to a loopback-only app and keep public Caddy routes disabled throughout private testing. The web service never needs Alpaca or CoinGecko keys. Public releases without rights must set all three TradFi flags to false on both services and omit Alpaca credentials. Local flags cannot establish permission.

1. Complete both identity checks, validate the CA, and verify migration hashes, provider access expiry, directory freshness, disk and egress headroom. Check the shared ledger and [automatic budget controls](EGRESS.md#automatic-egress-control). Calendar-month credit windows and rolling egress require no monthly configuration. Set `COINGECKO_ACCESS_EXPIRES_AT`, `COINGECKO_EXPECTED_MONTHLY_LIMIT` and `COINGECKO_SERVICE_RESERVE` from the account and approved policy. Keep `RWABIT_RPM_CAP` at or below the approved rate. Use the retention defaults in .env.example.
2. With separate authorization for Alpaca diagnostics and suitable private access, use the worker environment for `npm run tradfi:check`. The paper clock and calendar must agree. Require IEX access and verify the full roster without relaxing class checks. With TradFi off, skip this command.
3. With new approval for a measured run, stop any maintenance worker and ensure the lease is free. Keep `INGEST_ENABLED=false` in the persistent environment. Run a transient unit with the separately approved time limit in seconds. Use the status command in section 8 before, during and immediately after. The explicit process override below applies only to this unit.

```sh
sudo systemctl stop rwabit-worker.service
sudo systemd-run --wait --pipe --collect --uid=rwabit-worker --working-directory=/srv/rwabit/app \
  -p EnvironmentFile=/etc/rwabit/worker.env -E PATH=/opt/node/bin:/usr/bin:/bin \
  /opt/node/bin/npm run tradfi:check
# Replace APPROVED_SECONDS only after a new budget and duration are authorized.
sudo systemd-run --unit=rwabit-validation --wait --pipe --collect --uid=rwabit-worker \
  --working-directory=/srv/rwabit/app -p EnvironmentFile=/etc/rwabit/worker.env \
  -E PATH=/opt/node/bin:/usr/bin:/bin /usr/bin/env INGEST_ENABLED=true TRUST_PROXY=false \
  /usr/bin/timeout --foreground --preserve-status --signal=INT APPROVED_SECONDS \
  /opt/node/bin/node --import tsx scripts/worker.ts
```

4. Inspect `throughput.completeActiveMinutes` immediately while samples are in the rolling 15-minute window. Require at least three complete minutes and 20 successes, then verify sustained `sufficientForRecurringDemand=true` after recovery with a stable or shrinking queue. Check priority deadline misses, tier intervals, per-lane progress, DEX cursors, stock history bars and failures. The main sufficiency flag uses full minutes from this run. The separate rolling window includes downtime. A capacity-limited target plan can still have sufficient throughput for its adapted intervals. Verify credits against the persistent ledger, including non-scan service calls. The 190/min Alpaca ceiling includes five starts reserved for current work. Do not generate traffic to hit a rate target.
5. On exit verify `workerLeaseHeld=false`, a final stop timestamp, zero active Alpaca calls and no claimed assets. Pending historical cursors are normal. Verify the following bounded read in the dedicated database if needed.

```sql
SELECT count(*) AS outstanding_claims
FROM rwabit.asset WHERE schedule ? 'claimedDue';
```

6. Restore all public-safe flags, restart the web service and check the private listener before exposing HTTPS. Confirm public responses omit unlicensed TradFi data. Enable continuous operation only after review and separate approval. To abort a validation use `sudo systemctl stop rwabit-validation.service`. A failed gate leaves continuous ingestion disabled.

## 8. Operate, stop, and update

Inspect service state and recent logs:

```sh
sudo systemctl status rwabit-web.service rwabit-worker.service caddy --no-pager
sudo journalctl -u rwabit-web.service -n 100 --no-pager
sudo journalctl -u rwabit-worker.service -n 100 --no-pager
sudo journalctl -u caddy -n 100 --no-pager
sudo systemd-run --wait --pipe --collect --uid=rwabit-worker --working-directory=/srv/rwabit/app \
  -p EnvironmentFile=/etc/rwabit/worker.env -E PATH=/opt/node/bin:/usr/bin:/bin /opt/node/bin/npm run worker:status
curl -fsS https://rwabit.example.duckdns.org/api/health
```

Require an available health response and a recent worker heartbeat when ingestion is authorized. The maintenance-only loop has no scanning heartbeat. Confirm no other machine holds the leader lease. Check the billing dates, opening usage, account access expiry, monthly ceiling of 450,000, protected 50,000 reserve and 30,000 service allocation before separately approving ingestion. Then set `INGEST_ENABLED=true` in `worker.env` and restart only the worker. To enable TradFi, also verify display, storage and derived-data permissions for the intended audience, confirm IEX entitlement, set all three TradFi flags in both files, supply the worker keys and restart both services. Inspect `worker:status` for failures and the last history check. Disable all three flags and restart both services on rights expiry. Avoid logging request URLs since they can contain wallet addresses.

Follow live logs with `sudo journalctl -fu rwabit-worker.service`. Stop and start processes independently:

```sh
sudo systemctl stop rwabit-worker.service
sudo systemctl stop rwabit-web.service
sudo systemctl start rwabit-web.service
sudo systemctl start rwabit-worker.service
```

For each update, use the repository's approved release branch/tag and preserve the out-of-tree environment file. The following updates the checkout in place; take a VM backup first and verify the selected Git ref before restarting:

```sh
cd /srv/rwabit/app
sudo -u rwabit git fetch --all --tags
sudo systemctl stop rwabit-worker.service rwabit-web.service
sudo chown -R rwabit:rwabit /srv/rwabit/app/.next/cache
sudo -u rwabit git checkout --detach APPROVED_RELEASE_REF
sudo -u rwabit env PATH="/opt/node/bin:/usr/bin:/bin" npm ci
sudo -u rwabit env PATH="/opt/node/bin:/usr/bin:/bin" npm run build
sudo install -d -o rwabit-web -g rwabit -m 0750 /srv/rwabit/app/.next/cache
sudo chown -R rwabit-web:rwabit /srv/rwabit/app/.next/cache
sudo systemctl restart rwabit-web.service
# Only if previously authorized and running
sudo systemctl restart rwabit-worker.service
sudo systemctl status rwabit-web.service rwabit-worker.service --no-pager
```

Run `npm run db:check` before a release that changes database code. Apply reviewed migrations only as an explicit, separately approved operation; never add `npm run db:migrate` to boot or update automation. To roll back, check out the previous approved ref, run `npm ci` and `npm run build`, then restart both services.

## Limits and alternatives

This is genuinely $0 only while the instance, networking, storage, DNS, Supabase use, and any provider access remain within free allowances. Oracle Always Free capacity is not guaranteed in every region or at every time, and its idle-reclamation rule makes it unsuitable as a hard 24/7 availability promise. Free hostnames have their own terms and can be less durable than a domain you own. [Supabase Free](https://supabase.com/pricing) has a 500 MB database limit, 5 GB uncached egress allowance and can pause after a week of inactivity. Monitor its usage and the database size/retention safeguards in [`docs/SUPABASE.md`](SUPABASE.md). The public application can also incur provider/API costs if its upstream worker is ever enabled.

If OCI cannot allocate Always Free A1, or if guaranteed continuous uptime is needed, the closest viable alternative is a small paid ARM VM (or other always-on Linux VM) with the same systemd/Caddy setup. A split frontend on a free web host does not solve continuous worker hosting by itself. Do not activate paid hosting or paid data services without approval.

## Official references

- [Oracle Cloud Free Tier registration](https://www.oracle.com/cloud/free/)
- [OCI Always Free resources, quotas, and reclaim conditions](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [OCI Free Tier and trial lifecycle](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm)
- [OCI first Linux VM tutorial](https://docs.oracle.com/en-us/iaas/Content/Compute/tutorials/first-linux-instance/overview.htm)
- [Node.js releases and LTS status](https://nodejs.org/en/about/previous-releases)
- [Node.js downloads and checksum verification](https://nodejs.org/en/download)
- [Supabase PostgreSQL connection options](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Next.js self-hosting](https://nextjs.org/docs/app/guides/self-hosting)
- [Caddy installation](https://caddyserver.com/docs/install#debian-ubuntu-raspbian) and [automatic HTTPS](https://caddyserver.com/docs/automatic-https)
- [systemd service units](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)
- [DuckDNS free hostname service](https://www.duckdns.org/)
