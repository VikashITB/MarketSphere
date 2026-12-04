#!/bin/sh
set -eu

node -e 'const { migrate } = require("./dist/src/db/migrate"); const { seed } = require("./dist/src/db/seed"); const { pool } = require("./dist/src/db/client"); (async () => { await migrate(); if (process.env.SEED_DEVELOPMENT_DATA === "true") await seed(); })().catch((error) => { console.error("Database initialization failed:", error); process.exitCode = 1; }).finally(() => pool.end());'
exec node dist/src/server.js
