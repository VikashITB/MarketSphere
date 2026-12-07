#!/bin/sh
set -eu

attempt=0
until node -e 'const { migrate } = require("./dist/src/db/migrate"); const { seed } = require("./dist/src/db/seed"); const { pool } = require("./dist/src/db/client"); (async () => { await migrate(); if (process.env.SEED_DEVELOPMENT_DATA === "true") await seed(); })().catch((error) => { console.error("Database initialization failed:", error); process.exitCode = 1; }).finally(() => pool.end());'; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then echo "Database initialization failed after 30 attempts" >&2; exit 1; fi
  echo "Database is not ready; retrying initialization (attempt $((attempt + 1))/30)"
  sleep 2
done
exec node dist/src/server.js
