# Deploying to one small Linux VM

The same Compose file runs the demo in production, with one overlay: [`docker-compose.prod.yml`](../docker-compose.prod.yml). Nothing here has been deployed by the repository's tooling; these are the steps for whoever deploys it.

## What you need

- A Linux VM with 2 vCPU and 4 GB of memory, Docker Engine, and Docker Compose v2.24 or newer (the overlay uses the `!reset` merge tag).
- A domain name whose A (and AAAA, if any) record points at the VM.
- Ports 80 and 443 open to the internet. Nothing else needs to be.
- An Anthropic API key.

## Deploy

```bash
git clone https://github.com/punyakrit/lomi-labs-take-home.git && cd lomi-labs-take-home
cp .env.example .env
```

Edit `.env` and set at least:

| Variable               | Value                                                                             |
| ---------------------- | --------------------------------------------------------------------------------- |
| `SITE_ADDRESS`         | The domain name, for example `review.example.com`. Caddy obtains its certificate. |
| `POSTGRES_PASSWORD`    | A long random password. The overlay refuses to start without it.                  |
| `ANTHROPIC_API_KEY`    | The key. Without it, extraction fails visibly with `llm_not_configured`.          |
| `LLM_DAILY_CALL_LIMIT` | Optional; the overlay defaults to 300 model calls per UTC day.                    |

Then start everything. `COMPOSE_FILE` makes every later `docker compose` command use both files, in any shell:

```bash
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
docker compose up --detach --build --wait
```

Migrations run and the three fixtures are seeded on first start, as in development. Open `https://<SITE_ADDRESS>/`.

Check it:

```bash
curl -fsS https://<SITE_ADDRESS>/healthz          # web
curl -fsS https://<SITE_ADDRESS>/api/readyz       # API through the web proxy: Postgres and Redis
docker compose exec worker \
  node -e "fetch('http://127.0.0.1:3002/readyz').then((r) => r.text()).then(console.log)"
```

The worker's readiness report shows `"llm":{"provider":"anthropic","model":"claude-sonnet-5-5","configured":true}` when the key is set. It never shows the key.

## What the overlay changes

| Concern       | Development (`docker-compose.yml`)              | Production overlay                                                                                       |
| ------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Public ports  | web 3000, API 3001, Postgres 55432, Redis 56379 | Caddy 80 and 443 only. Caddy routes everything to the web app, which proxies `/api` to the API.          |
| TLS           | none                                            | Caddy 2.11.9, automatic certificates, HSTS; certificates persist in the `caddy-data` volume.             |
| Memory limits | none                                            | postgres 768M, worker 512M, api 384M, web 384M, migrate 384M, redis 128M (`maxmemory 96mb`), caddy 128M. |
| Node heap     | default                                         | `--max-old-space-size` below each container limit.                                                       |
| Logs          | unbounded                                       | json-file, 10 MB × 3 files per container.                                                                |
| Restart       | `unless-stopped` for long-running services      | the same, set explicitly.                                                                                |
| Abuse limits  | permissive defaults, no daily cap               | rate limits, daily LLM cap, trusted proxy ranges (below).                                                |

The OpenAPI document and its docs page stay reachable through the web proxy at `/api/openapi.json` and `/api/docs/`.

## Abuse protection

A public demo can be used to spend someone else's LLM budget or to fill a database. Each limit is configured from the environment, and each one fails visibly.

| Protection                     | Where                              | Default (overlay)                                         | When exceeded                                                                                                                                                       |
| ------------------------------ | ---------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Uploads, new versions, retries | API, per client IP                 | 20 per hour (`RATE_LIMIT_UPLOADS`)                        | `429` problem details `RATE_LIMITED` with `Retry-After`; the upload dialog shows the sentence.                                                                      |
| Reviews                        | API, per client IP                 | 300 per 10 minutes (`RATE_LIMIT_REVIEWS`)                 | `429 RATE_LIMITED`; the value row shows it and keeps the reviewer's input.                                                                                          |
| LLM calls                      | Worker, all instances, per UTC day | 300 (`LLM_DAILY_CALL_LIMIT`)                              | The run fails with `llm_daily_limit` ("The daily limit of 300 model calls was reached. Retry after 00:00 UTC."), shown in the list and on the document, with Retry. |
| Upload size                    | API; Caddy                         | 10 MiB (`MAX_UPLOAD_BYTES`); Caddy cuts bodies over 12 MB | `413 PAYLOAD_TOO_LARGE`.                                                                                                                                            |
| Upload type                    | API                                | `%PDF-` within the first 1024 bytes                       | `415 NOT_A_PDF`.                                                                                                                                                    |

Notes:

- **The client IP.** Caddy ignores any `X-Forwarded-For` a client sends and sets it to the client's address. The web proxy passes it on, and the API trusts it only from addresses in `TRUSTED_PROXIES`. The overlay sets that to the private ranges, because the API is reachable only on the Docker network. Do not set `TRUSTED_PROXIES` when nothing in front overwrites the header, or clients could choose their own rate-limit bucket ([ADR 0020](adr/0020-abuse-protection-for-a-public-demo.md)).
- **Rate-limit counters live in the API process's memory.** They reset when the API restarts, and they count per API instance; one instance serves this demo. Redis holds only jobs.
- **The daily LLM counter lives in Postgres** (`llm_usage_day`). A call is reserved in the same statement that checks the limit, so concurrent workers never overshoot. Calls that end in an error still count, because they still cost.

## Operations

```bash
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
docker compose ps                          # health of every service
docker compose logs --follow worker        # JSON logs (document text only at debug level)
git pull && docker compose up --detach --build --wait     # upgrade; migrations run first
docker compose exec -T postgres pg_dump -U lomi lomi > backup.sql   # back up the system of record
```

Redis needs no backup: it holds only jobs, which the worker's reconciler rebuilds from Postgres.

### Reset the demo data

This empties documents, versions, runs, values and reviews, then seeds version 1 of the fixtures again. It keeps the TLS certificates and today's LLM call count, so a reset does not reopen the daily budget. The three seeded documents are extracted again, which costs three model calls.

```bash
export COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml
docker compose stop worker api web
docker compose exec -T postgres psql -U lomi -d lomi -v ON_ERROR_STOP=1 -c \
  "TRUNCATE review, extracted_value, extraction_attempt, extraction_run, version_file, document_version, document"
docker compose exec -T redis redis-cli FLUSHALL
docker compose run --rm migrate    # migrations (none pending) and the seed
docker compose start api worker web
```

`TRUNCATE` is allowed even though values and reviews are append-only: the triggers that forbid `UPDATE` and `DELETE` are row triggers, which `TRUNCATE` does not fire. To wipe everything, the daily counter and the certificates included, run `docker compose down --volumes` instead; the certificates are then issued again on the next start.
