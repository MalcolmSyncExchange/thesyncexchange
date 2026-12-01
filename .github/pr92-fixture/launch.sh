#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$PWD
name="tse-pr92-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
scratch=$(mktemp -d)
cleanup() {
  docker rm -fv "$name-worker" "$name-broker" "$name-storage" "$name-rest" "$name-auth" "$name-db" >/dev/null 2>&1 || :
  docker network rm "$name" >/dev/null 2>&1 || :
  sudo rm -rf "$scratch"
}
trap cleanup EXIT
password=$(openssl rand -hex 24)
jwt=$(openssl rand -hex 48)
echo "::add-mask::$password"
echo "::add-mask::$jwt"
export DB_PASSWORD="$password" FIXTURE_JWT="$jwt"
worker_uid=42092
broker_uid=42093
socket_gid=42094
aggregate_tasks(){
  ps -eLo ruid= | awk -v phase="$1" -v worker="$worker_uid" '$1==1000{shared++} $1==worker{dedicated++}
    END{printf "host tasks %s: UID 1000=%d dedicated UID %s=%d\n",phase,shared,worker,dedicated}'
}
decoder(){
  local phase=$1 uid=$2 status init=()
  if [ "${3:-}" = init ]; then init=(--init); fi
  if docker run --rm --pull never --network none --cap-drop ALL --security-opt no-new-privileges --read-only     "${init[@]}" --user "$uid:$uid" --tmpfs "/work:rw,noexec,nosuid,nodev,size=512m,mode=700,uid=$uid,gid=$uid"     --entrypoint /usr/local/bin/node pr92-local-proof:fixture --test --test-name-pattern='source: WAV' /app/tests/media-worker-media.test.mjs     > "$scratch/decoder-$phase-$uid.log" 2>&1; then status=0; else status=$?; fi
  printf 'stock confined decoder %s uid=%s exit=%s\n' "$phase" "$uid" "$status"
  return "$status"
}
aggregate_tasks before
decoder before 1000 || :
decoder before "$worker_uid"
docker network create --internal "$name" >/dev/null
test "$(docker network inspect -f '{{.Internal}}' "$name")" = true
db_image=public.ecr.aws/supabase/postgres@sha256:6942962433a569e87f228b4d4ab7e11db5deca64e43babb3a038443ad6c4f1bb
storage_image=public.ecr.aws/supabase/storage-api@sha256:105a2584129c9600aebed6f5ac49ca4371c92b996ecd1af7179750333e9e2120
rest_image=public.ecr.aws/supabase/postgrest@sha256:85258123312dc496ad4c2ed832154a65e9746f84df0d6d09b44229ff9230c08e
auth_image=public.ecr.aws/supabase/gotrue@sha256:c0c25187a6b835e65a6f6e6c6b39d090e832d40e6de5186f2c038e0411944232
for image in "$db_image" "$storage_image" "$rest_image" "$auth_image"; do
  echo "Prepare pinned image $image"
  if docker image inspect "$image" >/dev/null 2>&1; then continue; fi
  pulled=false
  for delay in 0 8 16; do
    sleep "$delay"
    if docker pull "$image" >/dev/null; then pulled=true; break; fi
  done
  if ! "$pulled"; then echo "Pinned image unavailable: $image" >&2; exit 1; fi
done
docker run -d --pull never --network "$name" --name "$name-db" --network-alias db -e POSTGRES_PASSWORD="$password" -e POSTGRES_USER=supabase_admin "$db_image" >/dev/null
admin(){ docker exec -i "$name-db" psql -U supabase_admin -d postgres -Xq -v ON_ERROR_STOP=1; }
sql(){ docker exec -i "$name-db" psql -U postgres -d postgres -Xq -v ON_ERROR_STOP=1; }
for i in $(seq 1 60); do
 if docker exec "$name-db" pg_isready -h 127.0.0.1 -U supabase_admin >/dev/null 2>&1; then break; fi
 sleep 1
done
for role in supabase_storage_admin authenticator supabase_auth_admin; do printf "alter role %s password '%s';\n" "$role" "$password"; done | admin
admin <<'SQL'
alter system set supautils.policy_grants = '{"postgres":["storage.objects"]}';
alter system set supautils.drop_trigger_grants = '{"postgres":["storage.objects"]}';
select pg_reload_conf();
SQL
docker run -d --pull never --network "$name" --name "$name-storage" --network-alias storage \
 -e DATABASE_URL="postgres://supabase_storage_admin:$password@db:5432/postgres" -e PGRST_JWT_SECRET="$jwt" -e AUTH_JWT_SECRET="$jwt" \
 -e POSTGREST_URL=http://rest:3000 -e STORAGE_BACKEND=file -e FILE_STORAGE_BACKEND_PATH=/tmp/objects \
 -e TENANT_ID=stub -e REGION=local -e GLOBAL_S3_BUCKET=stub -e FILE_SIZE_LIMIT=150000000 -e STORAGE_PORT=5000 "$storage_image" >/dev/null
for i in $(seq 1 60); do
 if docker exec "$name-storage" node -e 'fetch("http://127.0.0.1:5000/status").then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))' >/dev/null 2>&1; then break; fi
 if [ "$i" = 60 ]; then echo 'Private Storage startup failed' >&2; exit 1; fi
 sleep 1
done
docker run -d --pull never --network "$name" --name "$name-auth" --network-alias auth \
 -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://auth:9999 \
 -e GOTRUE_SITE_URL=http://auth:9999 -e GOTRUE_DB_DRIVER=postgres \
 -e GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:$password@db:5432/postgres" \
 -e GOTRUE_JWT_SECRET="$jwt" -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated "$auth_image" >/dev/null
for i in $(seq 1 60); do
 if docker exec "$name-storage" node -e 'fetch("http://auth:9999/health").then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))' >/dev/null 2>&1; then break; fi
 if [ "$i" = 60 ]; then echo 'Private Auth startup failed' >&2; exit 1; fi
 sleep 1
done
export LC_ALL=C
for file in supabase/migrations/*.sql; do
  base=$(basename "$file")
  printf 'Replay %s\n' "$base"
  case "$base" in
    0020_remove_auth_profile_role_triggers.sql) admin < "$file"; continue ;;
    20261119004313_digitalocean_november_20usd_ceiling.sql)
      echo "update submission_media.do_control set month='2026-11' where singleton;" | sql ;;
    20261120185517_guided_rights_submission_confirmation.sql)
      echo 'create role media_broker_production_login nologin;' | admin
      python3 - <<'PY' | sql
import json
print(next(x['definition'] for x in json.load(open('docs/audio-reconstruction/production-schema-evidence.json'))['functions'] if x['schema']=='submission_media' and x['name']=='vm_audit_immutable'))
PY
      cat tests/fixtures/production-rights/20261029023407_artist_master_ownership_rows.sql tests/fixtures/production-rights/20261029032813_artist_structured_rights_and_agreements.sql | sql ;;
  esac
  sql < "$file"
  case "$base" in
    20261009010228_slice3_media_execution_permits.sql)
      sql < docs/slice3-foundation/storage-protection.sql
      echo 'Stock Storage Gate 2 applied' ;;
    20261119213500_digitalocean_35usd_allowance.sql)
      echo "update submission_media.do_control set month=to_char(clock_timestamp() at time zone 'UTC','YYYY-MM') where singleton;" | sql ;;
  esac
done
docker run -d --pull never --network "$name" --name "$name-rest" --network-alias rest \
 -e PGRST_DB_URI="postgres://authenticator:$password@db:5432/postgres" -e PGRST_DB_SCHEMAS=public,storage -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$jwt" "$rest_image" >/dev/null
for service in db storage rest auth; do test "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$name-$service")" = 0; done
echo 'Private database, Storage and REST replay completed with no published ports'
aggregate_tasks after
decoder after 1000 || :
if ! decoder after "$worker_uid"; then
  decoder after-init "$worker_uid" init || :
  echo 'Dedicated worker failed the unchanged after-services decoder control'
  exit 1
fi
export BROKER_PASSWORD=$(openssl rand -hex 24)
echo "::add-mask::$BROKER_PASSWORD"
printf "create role fixture_broker login noinherit password '%s'; grant submission_media_broker to fixture_broker;\n" "$BROKER_PASSWORD" | admin
cp tests/helpers/immutable-source-fixture.mjs "$scratch/immutable-source-fixture.mjs"
printf '\nexport function registerNativeFixtureSource(db,value){ ready.set(db,value); }\n' >> "$scratch/immutable-source-fixture.mjs"
chmod 644 "$scratch/immutable-source-fixture.mjs"
export WORKER_IMAGE_ID=$(docker image inspect pr92-local-proof:fixture -f '{{.Id}}')
mkdir "$scratch/exchange"
sudo chown "$worker_uid:$socket_gid" "$scratch/exchange"
sudo chmod 2770 "$scratch/exchange"
chmod 755 "$scratch"
# The controller shares only a fixture-local Unix socket and per-job command
# files. The unchanged parser receives its ordinary explicit empty environment.
docker run -d --pull never --name "$name-worker" --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user "$worker_uid:$worker_uid" --group-add "$socket_gid" \
 --tmpfs "/work:rw,noexec,nosuid,nodev,size=512m,mode=700,uid=$worker_uid,gid=$worker_uid" \
 --mount "type=bind,src=$scratch/exchange,dst=/fixture" \
 --mount "type=bind,src=$(dirname "$0")/worker.mjs,dst=/fixture-worker.mjs,readonly" \
 --entrypoint /usr/local/bin/node pr92-local-proof:fixture /fixture-worker.mjs >/dev/null
for i in $(seq 1 40); do
 if sudo test -f "$scratch/exchange/worker-ready"; then echo 'Network-disabled confined worker ready'; break; fi
 if [ "$i" = 40 ] || [ "$(docker inspect -f '{{.State.Running}}' "$name-worker")" != true ]; then
  docker logs "$name-worker" 2>&1 | grep -E 'audio_unreadable|MediaError' || :
  echo 'Network-disabled worker failed pre-claim verification' >&2; exit 1
 fi
 sleep 0.25
done
docker run --rm --pull never --network "$name" --read-only --cap-drop ALL --security-opt no-new-privileges --user "$broker_uid:$broker_uid" --group-add "$socket_gid" \
 --tmpfs "/work:rw,noexec,nosuid,nodev,size=512m,mode=700,uid=$broker_uid,gid=$broker_uid" \
 --mount "type=bind,src=$scratch/exchange,dst=/fixture" \
 --mount "type=bind,src=$root,dst=/src,readonly" \
 --mount "type=bind,src=$scratch/immutable-source-fixture.mjs,dst=/src/tests/helpers/immutable-source-fixture.mjs,readonly" \
 --mount "type=bind,src=$(dirname "$0")/exercise.mjs,dst=/exercise.mjs,readonly" \
 -e DB_PASSWORD -e BROKER_PASSWORD -e FIXTURE_JWT -e WORKER_IMAGE_ID \
 --entrypoint /usr/local/bin/node pr92-local-proof:fixture /exercise.mjs
