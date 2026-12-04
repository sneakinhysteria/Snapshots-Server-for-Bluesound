#!/bin/sh
# Home Assistant add-on entry point: port from the add-on options, Supervisor discovery for the integration.
set -e
PORT=$(node -e 'try{const o=JSON.parse(require("fs").readFileSync("/data/options.json","utf8"));console.log(o.port||8090)}catch{console.log(8090)}')
export PORT

# Tell Home Assistant where the server is, once it answers (host network: Core reaches it on 127.0.0.1).
(
  for i in $(seq 1 60); do
    curl -fs "http://127.0.0.1:$PORT/api/info" >/dev/null 2>&1 && break
    sleep 2
  done
  if [ -n "$SUPERVISOR_TOKEN" ]; then
    curl -fs -X POST -H "Authorization: Bearer $SUPERVISOR_TOKEN" -H "Content-Type: application/json" \
      -d "{\"service\":\"bluesound_snapshots\",\"config\":{\"host\":\"127.0.0.1\",\"port\":$PORT}}" \
      http://supervisor/discovery >/dev/null && echo "Discovery sent to Home Assistant (port $PORT)" \
      || echo "Discovery could not be sent"
  fi
) &

exec node --disable-warning=ExperimentalWarning /app/src/server.ts
