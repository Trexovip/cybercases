#!/bin/sh
# Waits for the database, prepares it, then starts the app.
# With DEMO_MODE=true the demo data is reloaded on every start (set DEMO_RESET_ON_START=false to keep changes).
set -e
cd /app/server
node scripts/wait-db.js
if [ "$DEMO_MODE" = "true" ] && [ "${DEMO_RESET_ON_START:-true}" = "true" ]; then
  node scripts/demo.js
else
  node scripts/init-db.js
fi
exec node src/index.js
