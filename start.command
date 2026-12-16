#!/bin/bash
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 22+ is required. Install from https://nodejs.org/"
  read -r -p "Press Enter to exit..."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies for first-time setup..."
  npm install
fi

if [ ! -f "dist/index.html" ]; then
  echo "Building production UI bundle..."
  npm run build
fi

if ! curl -sf http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
  echo "Starting Co-op Mart Back-Office on http://localhost:3000 ..."
  NODE_ENV=production node server.ts &
  SERVER_PID=$!

  for _ in $(seq 1 30); do
    if curl -sf http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  open "http://localhost:3000"
  wait "$SERVER_PID"
else
  open "http://localhost:3000"
fi
