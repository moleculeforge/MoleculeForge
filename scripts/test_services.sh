#!/usr/bin/env bash
# Run a command with a throw-away PostgreSQL and Redis, so the adapter tests (V34) also cover the real servers.
#   scripts/test_services.sh pnpm --dir server test
# Uses MF_TEST_POSTGRES_URL / MF_TEST_REDIS_URL when they are already set (CI service containers).
# Anything that is not installed is left out, with a note; the tests then use PGlite and the in-process ranking.
set -euo pipefail
dir=$(mktemp -d); pg_pid=""; redis_pid=""
cleanup() {
  [[ -n "$redis_pid" ]] && kill "$redis_pid" 2>/dev/null || true
  if [[ -n "$pg_pid" ]]; then kill -INT "$pg_pid" 2>/dev/null || true; wait "$pg_pid" 2>/dev/null || true; fi
  rm -rf "$dir"
}
trap cleanup EXIT

if [[ -z "${MF_TEST_POSTGRES_URL:-}" ]]; then
  bin=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)
  [[ -z "$bin" ]] && command -v initdb >/dev/null && bin=$(dirname "$(command -v initdb)")
  if [[ -n "$bin" ]]; then
    run=(); if [[ $EUID -eq 0 ]]; then chown postgres "$dir"; run=(setpriv --reuid=postgres --regid=postgres --clear-groups); fi
    port=$((20000 + RANDOM % 20000))
    "${run[@]}" "$bin/initdb" -D "$dir/pg" -U mf -A trust --no-sync >/dev/null
    "${run[@]}" "$bin/postgres" -D "$dir/pg" -k "$dir" -h 127.0.0.1 -p "$port" -c fsync=off >"$dir/pg.log" 2>&1 &
    pg_pid=$!
    for _ in $(seq 60); do "$bin/pg_isready" -q -h 127.0.0.1 -p "$port" && break; sleep 0.25; done
    export MF_TEST_POSTGRES_URL="postgres://mf@127.0.0.1:$port/postgres"
  else echo "PostgreSQL is not installed: testing with PGlite only" >&2; fi
fi
if [[ -z "${MF_TEST_REDIS_URL:-}" ]]; then
  if command -v redis-server >/dev/null; then
    port=$((40000 + RANDOM % 20000))
    redis-server --port "$port" --bind 127.0.0.1 --save "" --appendonly no --dir "$dir" >"$dir/redis.log" 2>&1 &
    redis_pid=$!
    for _ in $(seq 40); do redis-cli -p "$port" ping >/dev/null 2>&1 && break; sleep 0.25; done
    export MF_TEST_REDIS_URL="redis://127.0.0.1:$port/0"
  else echo "Redis is not installed: testing the in-process ranking only" >&2; fi
fi
"$@"
