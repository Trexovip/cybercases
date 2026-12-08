#!/bin/sh
# Starts Cyber Case Desk in one container:
#   1. keeps everything in $DATA_DIR (default /data): database, uploaded files, generated secrets
#   2. starts the built-in PostgreSQL unless DATABASE_URL points to an outside database
#   3. prepares the database tables, then starts the app
# The first visit to the app then asks for the admin username and password.
# With DEMO_MODE=true the demo data is reloaded on every start (set DEMO_RESET_ON_START=false to keep changes).
set -e
DATA_DIR="${DATA_DIR:-/data}"
APP_USER="${APP_USER:-node}"
cd /app/server

mkdir -p "$DATA_DIR"
if [ "$(id -u)" = "0" ]; then
  chown "$APP_USER:$APP_USER" "$DATA_DIR"
  AS="setpriv --reuid=$APP_USER --regid=$APP_USER --init-groups"
  export HOME="$(getent passwd "$APP_USER" | cut -d: -f6)"
else
  AS=""
fi
run() { $AS "$@"; }
run mkdir -p "$DATA_DIR/uploads"
export UPLOAD_DIR="${UPLOAD_DIR:-$DATA_DIR/uploads}"

# Secrets: generated once and kept in the data folder, unless you set them yourself.
secret() {
  f="$DATA_DIR/.$1"
  [ -s "$f" ] || run node -e "require('fs').writeFileSync('$f', require('crypto').randomBytes(48).toString('hex'), { mode: 0o600 })"
  cat "$f"
}
[ -n "$JWT_SECRET" ] || JWT_SECRET="$(secret jwt_secret)"
export JWT_SECRET

PGPID=""
if [ -z "$DATABASE_URL" ]; then
  PGBIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)"
  [ -n "$PGBIN" ] || { echo "PostgreSQL is not installed in this image and DATABASE_URL is not set."; exit 1; }
  PGDATA="$DATA_DIR/postgres"
  if [ ! -s "$PGDATA/PG_VERSION" ]; then
    echo "Creating the built-in database in $PGDATA ..."
    run mkdir -p "$PGDATA"
    chmod 700 "$PGDATA" 2>/dev/null || true
    run "$PGBIN/initdb" -D "$PGDATA" -U ccd --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null
  fi
  run "$PGBIN/pg_ctl" -D "$PGDATA" -l "$DATA_DIR/postgres.log" -w -t 60 \
    -o "-c listen_addresses=127.0.0.1 -p 5432 -k /tmp -c max_connections=40" start
  export DATABASE_URL="postgres://ccd@127.0.0.1:5432/postgres"
  PGPID=1
fi

stop_db() { [ -n "$PGPID" ] && run "$PGBIN/pg_ctl" -D "$PGDATA" -m fast -w stop >/dev/null 2>&1 || true; }

run node scripts/wait-db.js
if [ "$DEMO_MODE" = "true" ] && [ "${DEMO_RESET_ON_START:-true}" = "true" ]; then
  run node scripts/demo.js
else
  run node scripts/init-db.js
  # Optional: creates an admin from ADMIN_USERNAME / ADMIN_PASSWORD. Without it, the first visit asks for one.
  if [ -n "$ADMIN_PASSWORD" ]; then run node scripts/seed.js; fi
fi

# Run the app; on stop, shut the app down first and then the database cleanly.
set +e
$AS node src/index.js &
APP=$!
trap 'kill -TERM $APP 2>/dev/null; wait $APP; stop_db; exit 0' TERM INT
wait $APP
CODE=$?
stop_db
exit $CODE
