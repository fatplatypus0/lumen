#!/usr/bin/env bash
# Checks AI provider fallback against the mock server.
#   npx tsx scripts/mock-llm.ts 4010 &   then start Lumen with an empty LUMEN_DATA_DIR on port 3100
#   bash scripts/test-fallback.sh
set -e
B=http://localhost:3100/api
M=http://127.0.0.1:4010
put() { curl -s -XPUT $B/settings -H 'content-type: application/json' -d "$1" | python3 -c "import json,sys; d=json.load(sys.stdin); print('  saved:', d.get('error') or [(p['name'],p['model'],p['key_hint']) for p in d['providers']])"; }
chain() { curl -s -XPOST $B/settings/test-chain -H 'content-type: application/json' -d '{}' | python3 -c "
import json,sys; d=json.load(sys.stdin)
print('  ->', 'served by '+d['served_by'] if d['ok'] else 'FAILED: '+d['error'][:160])
for a in d['attempts']: print('     ', 'ok ' if a['ok'] else 'xx ', a['provider'], a['model'], str(a['ms'])+'ms', a.get('error',''))"; }
prov() { echo "{\"name\":\"$1\",\"base_url\":\"$M/$2/v1\",\"model\":\"$3\",\"api_key\":\"sk-test-$1-1234567\"}"; }

echo "1) primary rate-limited (429) -> fallback 1 answers"
put "{\"providers\":[$(prov Primary 429 gpt-4o-mini),$(prov Backup ok llama-3.3),$(prov Last ok gemini)]}"; chain
echo "2) same again: primary is cooling down (Retry-After 20s), so Backup is tried first"
chain
echo "3) primary 500 + fallback bad key -> third answers"
put "{\"providers\":[$(prov Primary 500 a),$(prov Backup 401 b),$(prov Last ok c)]}"; chain
echo "4) connection dropped + empty reply -> third answers"
put "{\"providers\":[$(prov Primary down a),$(prov Backup empty b),$(prov Last ok c)]}"; chain
echo "5) all fail with transient errors -> clear error, not fatal"
put "{\"providers\":[$(prov Primary 429 a),$(prov Backup 500 b),$(prov Last down c)]}"; chain
echo "6) all bad keys/models -> fatal (offline generator takes over)"
put "{\"providers\":[$(prov Primary 401 a),$(prov Backup 404 b)]}"; chain
echo "7) disabled provider is skipped"
put "{\"providers\":[{\"name\":\"Off\",\"base_url\":\"$M/429/v1\",\"model\":\"x\",\"api_key\":\"k\",\"enabled\":false},$(prov Backup ok b)]}"; chain
echo "8) 4 providers rejected"
put "{\"providers\":[$(prov A ok a),$(prov B ok b),$(prov C ok c),$(prov D ok d)]}"
echo "9) keep saved key when field left blank"
ID=$(curl -s $B/settings | python3 -c "import json,sys; print(json.load(sys.stdin)['providers'][1]['id'])")
put "{\"providers\":[{\"id\":\"$ID\",\"name\":\"Backup\",\"base_url\":\"$M/ok/v1\",\"model\":\"renamed-model\",\"api_key\":\"\"}]}"
echo "10) test one provider directly"
curl -s -XPOST $B/settings/test -H 'content-type: application/json' -d "{\"id\":\"$ID\"}"; echo
curl -s -XPOST $B/settings/test -H 'content-type: application/json' -d "{\"base_url\":\"$M/401/v1\",\"model\":\"m\",\"api_key\":\"bad\"}"; echo
