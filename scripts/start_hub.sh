#!/usr/bin/env bash
set -eo pipefail

PORT="${PORT:-8095}"
RESTART_INTERVAL="${RESTART_INTERVAL_SECONDS:-17400}"
HUB_OWNER="${HUB_OWNER:-notrequiredna}"
HUB_REPO="${HUB_REPO:-anya-wa-hub}"
VERCEL_APP_URL="${VERCEL_APP_URL:-https://asllm.vercel.app}"

echo "============================================================"
echo " AS Cloud AnyaBotV3 15-Slot Multi-Device Hub (5h Cycle)"
echo " Repo: $HUB_OWNER/$HUB_REPO | Port: $PORT"
echo "============================================================"

SERVER_PID=""
TUNNEL_PID=""

if [ -z "${HUB_SESSION_KEY:-}" ]; then
    echo "ERROR: HUB_SESSION_KEY secret is missing in Actions secrets."
    exit 1
fi
if [ -z "${HUB_RELAY_SECRET:-}" ]; then
    echo "ERROR: HUB_RELAY_SECRET secret is missing in Actions secrets."
    exit 1
fi

commit_state() {
    local tok="${HUB_GH_PAT:-${GITHUB_TOKEN:-}}"
    if [ -z "$tok" ]; then
        echo "[warn] No token available to publish endpoint.txt / sessions.enc"
        return 0
    fi
    git config user.name "github-actions[bot]"
    git config user.email "github-actions[bot]@users.noreply.github.com"
    git remote set-url origin "https://x-access-token:${tok}@github.com/${HUB_OWNER}/${HUB_REPO}.git"
    git fetch origin main --quiet || true
    [ -f "endpoint.txt" ] && git add -f endpoint.txt || true
    [ -f "state/sessions.enc" ] && git add -f state/sessions.enc || true
    if ! git diff --cached --quiet; then
        git commit -m "chore: sync encrypted hub state [skip ci]" || true
        git pull --rebase -X ours origin main >/dev/null 2>&1 || true
        git push origin main || echo "[warn] git push failed — check contents:write permission"
    fi
}

cleanup() {
    local rc=$?
    echo "[cycle] Graceful shutdown — saving encrypted 15-slot sessions..."
    if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
        kill -TERM "$SERVER_PID" 2>/dev/null || true
        for _ in $(seq 1 30); do
            kill -0 "$SERVER_PID" 2>/dev/null || break
            sleep 0.5
        done
    fi
    [ -n "$TUNNEL_PID" ] && kill -TERM "$TUNNEL_PID" 2>/dev/null || true
    commit_state
    exit "$rc"
}
trap cleanup SIGINT SIGTERM EXIT

start_node() {
    node hub/server.mjs &
    SERVER_PID=$!
    for _ in $(seq 1 45); do
        if ! kill -0 "$SERVER_PID" 2>/dev/null; then
            echo "ERROR: hub/server.mjs exited immediately."
            exit 1
        fi
        if curl -sf "http://127.0.0.1:$PORT/health" | grep -q '"ok":true'; then
            echo "[cycle] Hub healthy (PID $SERVER_PID)"
            return 0
        fi
        sleep 1
    done
    echo "[warn] Local health check timed out"
}

publish_url() {
    local pub="$1"
    echo "[tunnel] Live endpoint: $pub"
    echo "$pub" > endpoint.txt
    if [ -n "${HUB_RELAY_SECRET:-}" ]; then
        SIG=$(node -e "import('node:crypto').then(c=>console.log(c.createHmac('sha256',process.env.HUB_RELAY_SECRET).update(process.argv[1]).digest('hex')))" "$pub")
        curl -sf -X POST -H "Content-Type: application/json" \
          -d "{\"url\":\"$pub\",\"sig\":\"$SIG\"}" \
          "$VERCEL_APP_URL/api/health?action=anyahub_set_url" >/dev/null || true
    fi
    commit_state
}

start_tunnel() {
    command -v cloudflared >/dev/null 2>&1 || return 1
    for attempt in 1 2 3 4 5 6; do
        [ -n "$TUNNEL_PID" ] && kill -TERM "$TUNNEL_PID" 2>/dev/null || true
        rm -f tunnel.log
        cloudflared tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate > tunnel.log 2>&1 &
        TUNNEL_PID=$!
        for _ in $(seq 1 45); do
            sleep 1
            kill -0 "$TUNNEL_PID" 2>/dev/null || break
            URL=$(grep -oE "https://[-a-zA-Z0-9]+\.trycloudflare\.com" tunnel.log | grep -v "api.trycloudflare.com" | head -n 1 || true)
            if [ -n "$URL" ]; then
                publish_url "$URL"
                return 0
            fi
        done
        sleep 6
    done
    return 1
}

start_node
start_tunnel || true

ELAPSED=0
SYNC_EVERY=300
LAST_SYNC=0
while [ "$ELAPSED" -lt "$RESTART_INTERVAL" ]; do
    sleep 30
    ELAPSED=$((ELAPSED + 30))
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        echo "[cycle] Hub exited unexpectedly — restarting..."
        start_node
    fi
    if command -v cloudflared >/dev/null 2>&1 && { [ -z "$TUNNEL_PID" ] || ! kill -0 "$TUNNEL_PID" 2>/dev/null; }; then
        echo "[cycle] Tunnel dropped — reconnecting..."
        start_tunnel || true
    fi
    if [ $((ELAPSED - LAST_SYNC)) -ge "$SYNC_EVERY" ]; then
        LAST_SYNC=$ELAPSED
        curl -sf -X POST -H "x-hub-secret: ${HUB_RELAY_SECRET}" "http://127.0.0.1:$PORT/api/checkpoint" >/dev/null || true
        commit_state
    fi
done

echo "[cycle] 4h50m window complete — handing off to next 5h cycle."
