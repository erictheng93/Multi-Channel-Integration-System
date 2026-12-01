#!/usr/bin/env bash
# Preserve the current WebSocket connection switch, disable the five
# migration feature flags and record 0% rollout. The percentage does not route traffic.
set -euo pipefail

: "${API_BASE:?Set API_BASE to the API origin}"
: "${ADMIN_EMAIL:?Set ADMIN_EMAIL to the administrator email}"
# Explicit test, not ${VAR:?hint}: secret scanners read the hint text as a hardcoded value.
if [[ -z "${ADMIN_PASSWORD:-}" ]]; then
  echo 'ADMIN_PASSWORD is required' >&2
  exit 1
fi
api=${API_BASE%/}
if ! [[ "$api" =~ ^https://[^/@?#]+$ || "$api" =~ ^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$ ]]; then
  echo 'Use an HTTPS API origin (HTTP is allowed on loopback).' >&2
  exit 1
fi

jar=$(mktemp)
trap 'rm -f "$jar"' EXIT
curl_args=(--fail --silent --show-error --max-time 30)
bun -e 'process.stdout.write(JSON.stringify({email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD}))' |
  curl "${curl_args[@]}" --cookie-jar "$jar" -H 'Content-Type: application/json' \
    --data-binary @- "$api/api/auth/login" >/dev/null

read_status() {
  curl "${curl_args[@]}" --cookie "$jar" "$api/api/websocket/migration-status"
}
status=$(read_status)
is_reset() {
  bun -e '
    const s = await Bun.stdin.json()
    if (s.status !== "ok" || typeof s.websocketEnabled !== "boolean" || !s.featureFlags) {
      throw new Error("Invalid migration status")
    }
    const flags = ["websocketConnections", "durableObjectMessaging", "distributedLocking", "batchMessageProcessing", "realTimeTypingIndicators"]
    if (process.argv[1] && s.websocketEnabled !== (process.argv[1] === "true")) {
      throw new Error("WebSocket connection switch changed during reset")
    }
    process.exit(s.rolloutPercentage === 0 && flags.every(key => s.featureFlags[key] === false) ? 0 : 2)
  ' "${1:-}"
}
if is_reset <<< "$status"; then
  echo 'WebSocket migration flags and rollout are already reset.'
  exit 0
elif [[ $? != 2 ]]; then
  exit 1
fi
read -r -p "Keep the connection switch as-is, disable migration features and record 0% rollout on $api? Type yes: " confirm
if [[ "$confirm" != yes ]]; then
  echo 'Cancelled.'
  exit 0
fi

csrf=$(awk '$6 == "mcis_csrf" && $7 != "" { print $7; exit }' "$jar")
: "${csrf:?Login did not issue a CSRF cookie}"
curl "${curl_args[@]}" --cookie "$jar" -H "X-CSRF-Token: $csrf" -H 'Content-Type: application/json' \
  --data '{"rolloutPercentage":0,"migrationStrategy":"gradual","featureFlags":{"websocketConnections":false,"durableObjectMessaging":false,"distributedLocking":false,"batchMessageProcessing":false,"realTimeTypingIndicators":false}}' \
  "$api/api/websocket/migration-config" >/dev/null
original_switch=$(bun -e 'console.log((await Bun.stdin.json()).websocketEnabled)' <<< "$status")
if ! read_status | is_reset "$original_switch"; then
  echo 'Update was submitted but the status endpoint has not confirmed the requested configuration.' >&2
  exit 1
fi
echo 'Verified migration flags and rollout. This reset does not switch traffic to SSE.'
