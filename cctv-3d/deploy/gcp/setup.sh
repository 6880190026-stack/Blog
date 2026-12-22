#!/usr/bin/env bash
# ติดตั้ง CCTV 3D Floor Monitor บน Google Cloud: Cloud Run + Cloud SQL (PostgreSQL 16) + Cloud Storage
# รันซ้ำได้: ส่วนที่สร้างแล้วจะข้าม แล้ว build และ deploy เวอร์ชันใหม่
#   cp config.env.example config.env && nano config.env
#   gcloud auth login
#   ./setup.sh
set -euo pipefail
cd "$(dirname "$0")"
CONFIG="${CONFIG:-config.env}"   # ติดตั้งอีกชุด (โปรเจกต์อื่น) ได้ด้วย CONFIG=config.<ชื่อ>.env ./setup.sh
[ -f "$CONFIG" ] || { echo "ไม่พบ $CONFIG — คัดลอกจาก config.env.example แล้วแก้ค่า"; exit 1; }
# shellcheck disable=SC1091
. "./$CONFIG"
: "${PROJECT_ID:?}" "${REGION:?}" "${SERVICE:?}" "${DB_INSTANCE:?}" "${DB_TIER:?}" "${BUCKET:?}" "${ADMIN_USERNAME:?}"

gc() { gcloud --project "$PROJECT_ID" --quiet "$@"; }
step() { printf '\n== %s\n' "$*"; }
randpw() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "${1:-32}"; }

SA="${SERVICE}-run@${PROJECT_ID}.iam.gserviceaccount.com"
REPO="${REGION}-docker.pkg.dev/${PROJECT_ID}/${SERVICE}"
CONN="${PROJECT_ID}:${REGION}:${DB_INSTANCE}"

step "เปิด API ที่ต้องใช้"
gc services enable run.googleapis.com sqladmin.googleapis.com artifactregistry.googleapis.com \
  cloudbuild.googleapis.com secretmanager.googleapis.com storage.googleapis.com iam.googleapis.com

if [ "${AI_PROVIDER:-}" = "vertex" ]; then
  step "Gemini บน Vertex AI (ใช้สิทธิ์ service account ของแอป ไม่ต้องมี API key)"
  gc services enable aiplatform.googleapis.com
fi

step "Service account ของแอป ($SA)"
gc iam service-accounts describe "$SA" >/dev/null 2>&1 ||
  gc iam service-accounts create "${SERVICE}-run" --display-name="CCTV 3D (Cloud Run)"
gc projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$SA" --role=roles/cloudsql.client --condition=None >/dev/null
if [ "${AI_PROVIDER:-}" = "vertex" ]; then
  gc projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$SA" --role=roles/aiplatform.user --condition=None >/dev/null
fi

step "ถังเก็บผังและไฟล์ Excel (gs://$BUCKET) แบบส่วนตัว เปิด versioning"
if ! gc storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  gc storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
fi
gc storage buckets update "gs://$BUCKET" --versioning >/dev/null
gc storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectUser >/dev/null

# สำเนา Audit Log: ถังแยก ตั้ง Retention 365 วัน (ไฟล์ลบหรือเขียนทับไม่ได้จนครบกำหนด)
# แอปได้สิทธิ์ objectCreator อย่างเดียว: เขียนไฟล์ใหม่ได้ อ่าน/ลบ/แก้ไม่ได้
# ยังไม่ได้ "ล็อก" นโยบาย (ล็อกแล้วย้อนกลับไม่ได้) ล็อกเองเมื่อพร้อม: gcloud storage buckets update gs://<ถัง> --lock-retention-period
AUDIT_BUCKET="${AUDIT_BUCKET:-${BUCKET}-audit}"
step "ถังสำเนา Audit Log (gs://$AUDIT_BUCKET) Retention 365 วัน"
if ! gc storage buckets describe "gs://$AUDIT_BUCKET" >/dev/null 2>&1; then
  gc storage buckets create "gs://$AUDIT_BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention --retention-period=365d
fi
gc storage buckets describe "gs://$AUDIT_BUCKET" --format='value(retention_policy.isLocked)' | grep -qi true ||
  gc storage buckets update "gs://$AUDIT_BUCKET" --retention-period=365d >/dev/null
gc storage buckets add-iam-policy-binding "gs://$AUDIT_BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectCreator >/dev/null

step "Cloud SQL PostgreSQL 16 ($DB_INSTANCE) — ครั้งแรกใช้เวลาประมาณ 10 นาที"
if ! gc sql instances describe "$DB_INSTANCE" >/dev/null 2>&1; then
  gc sql instances create "$DB_INSTANCE" --database-version=POSTGRES_16 --edition=ENTERPRISE --tier="$DB_TIER" \
    --region="$REGION" --storage-type=SSD --storage-size=10 --storage-auto-increase \
    --backup-start-time=19:00 --enable-point-in-time-recovery --retained-backups-count=14
fi
gc sql databases describe cctv3d --instance="$DB_INSTANCE" >/dev/null 2>&1 ||
  gc sql databases create cctv3d --instance="$DB_INSTANCE"

secret_exists() { gc secrets describe "$1" >/dev/null 2>&1; }
put_secret() { printf '%s' "$2" | gc secrets create "$1" --data-file=- --replication-policy=user-managed --locations="$REGION" >/dev/null; }

step "ผู้ใช้ฐานข้อมูลและ secret"
if ! secret_exists "${SERVICE}-database-url"; then
  DB_PASS="$(randpw 32)"
  if gc sql users list --instance="$DB_INSTANCE" --format='value(name)' | grep -qx cctv3d; then
    gc sql users set-password cctv3d --instance="$DB_INSTANCE" --password="$DB_PASS"
  else
    gc sql users create cctv3d --instance="$DB_INSTANCE" --password="$DB_PASS"
  fi
  put_secret "${SERVICE}-database-url" "postgres://cctv3d:${DB_PASS}@/cctv3d?host=/cloudsql/${CONN}"
fi
NEW_ADMIN_PASS=""
if ! secret_exists "${SERVICE}-admin-password"; then
  NEW_ADMIN_PASS="$(randpw 20)"
  put_secret "${SERVICE}-admin-password" "$NEW_ADMIN_PASS"
fi
for s in "${SERVICE}-database-url" "${SERVICE}-admin-password"; do
  gc secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null
done

step "Build อิมเมจด้วย Cloud Build"
gc artifacts repositories describe "$SERVICE" --location="$REGION" >/dev/null 2>&1 ||
  gc artifacts repositories create "$SERVICE" --repository-format=docker --location="$REGION"
# service account เฉพาะงาน build: อ่านซอร์สในถัง build, เขียน log, push อิมเมจเข้า repo นี้เท่านั้น
BUILD_SA="${SERVICE}-build@${PROJECT_ID}.iam.gserviceaccount.com"
BUILD_BUCKET="gs://${PROJECT_ID}_${SERVICE}_build"
gc iam service-accounts describe "$BUILD_SA" >/dev/null 2>&1 ||
  gc iam service-accounts create "${SERVICE}-build" --display-name="CCTV 3D (Cloud Build)"
gc storage buckets describe "$BUILD_BUCKET" >/dev/null 2>&1 ||
  gc storage buckets create "$BUILD_BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
gc storage buckets add-iam-policy-binding "$BUILD_BUCKET" --member="serviceAccount:$BUILD_SA" --role=roles/storage.admin >/dev/null
gc artifacts repositories add-iam-policy-binding "$SERVICE" --location="$REGION" --member="serviceAccount:$BUILD_SA" --role=roles/artifactregistry.writer >/dev/null
gc projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$BUILD_SA" --role=roles/logging.logWriter --condition=None >/dev/null
TAG="$(date -u +%Y%m%d-%H%M%S)"
gc builds submit ../../server --region="$REGION" --tag "${REPO}/app:${TAG}" \
  --service-account="projects/${PROJECT_ID}/serviceAccounts/${BUILD_SA}" \
  --gcs-source-staging-dir="${BUILD_BUCKET}/source" --gcs-log-dir="${BUILD_BUCKET}/logs"

# ตามรอยเวอร์ชัน: commit ของซอร์สที่ deploy ติดไว้ที่ label ของ revision และบันทึกใน Audit Log ตอนระบบเริ่ม (system_started)
COMMIT="$(git -C ../.. rev-parse --short=10 HEAD 2>/dev/null || echo unknown)"
[ -z "$(git -C ../.. status --porcelain -- server 2>/dev/null)" ] || COMMIT="${COMMIT}-dirty"
step "Deploy Cloud Run ($SERVICE)"
ENV_FILE="$(mktemp)"
trap 'rm -f "$ENV_FILE"' EXIT
cat > "$ENV_FILE" <<YAML
NODE_ENV: production
STORAGE_DRIVER: gcs
GCS_BUCKET: "${BUCKET}"
COOKIE_SECURE: "true"
TRUST_PROXY: "1"
ADMIN_USERNAME: "${ADMIN_USERNAME}"
STREAM_ORIGINS: "${STREAM_ORIGINS:-}"
AUDIT_ARCHIVE_BUCKET: "${AUDIT_BUCKET}"
APP_COMMIT: "${COMMIT}"
MFA_REQUIRED_ROLES: "${MFA_REQUIRED_ROLES:-admin}"
MFA_ISSUER: "${MFA_ISSUER:-CCTV3D}"
YAML
if [ "${AI_PROVIDER:-}" = "vertex" ]; then
  AI_LOCATION="${AI_LOCATION:-global}"
  AI_HOST="aiplatform.googleapis.com"; [ "$AI_LOCATION" = "global" ] || AI_HOST="${AI_LOCATION}-aiplatform.googleapis.com"
  cat >> "$ENV_FILE" <<YAML
AI_AUTH: "gcp"
AI_BASE_URL: "https://${AI_HOST}/v1/projects/${PROJECT_ID}/locations/${AI_LOCATION}/endpoints/openapi"
AI_MODEL: "${AI_MODEL:-google/gemini-3.5-flash}"
AI_VISION_MODEL: "${AI_VISION_MODEL:-${AI_MODEL:-google/gemini-3.5-flash}}"
AI_TIMEOUT_MS: "${AI_TIMEOUT_MS:-60000}"
YAML
fi
# SMS สำหรับ OTP ของพอร์ทัลผู้ใช้เครื่อง (ทางเลือก): SMS_PROVIDER=thaibulksms + secret ${SERVICE}-sms-api-key / ${SERVICE}-sms-api-secret
SMS_SECRETS=""
if [ "${SMS_PROVIDER:-}" = "thaibulksms" ]; then
  for sec in sms-api-key sms-api-secret; do
    gc secrets describe "${SERVICE}-${sec}" >/dev/null 2>&1 || { echo "ยังไม่มี secret ${SERVICE}-${sec} (สร้างด้วย gcloud secrets create ก่อน)"; exit 1; }
    gc secrets add-iam-policy-binding "${SERVICE}-${sec}" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null
  done
  SMS_SECRETS=",SMS_API_KEY=${SERVICE}-sms-api-key:latest,SMS_API_SECRET=${SERVICE}-sms-api-secret:latest"
  cat >> "$ENV_FILE" <<YAML
SMS_PROVIDER: "thaibulksms"
SMS_SENDER: "${SMS_SENDER:-}"
YAML
fi
NET_ARGS=()
if [ -n "${VPC_NETWORK:-}" ]; then
  NET_ARGS=(--network="$VPC_NETWORK" --subnet="${VPC_SUBNET:?ตั้ง VPC_SUBNET ด้วย}" --vpc-egress=private-ranges-only)
fi
gc run deploy "$SERVICE" --region="$REGION" --image="${REPO}/app:${TAG}" \
  --service-account="$SA" --add-cloudsql-instances="$CONN" \
  --env-vars-file="$ENV_FILE" \
  --set-secrets="DATABASE_URL=${SERVICE}-database-url:latest,ADMIN_PASSWORD=${SERVICE}-admin-password:latest${SMS_SECRETS}" \
  --cpu=1 --memory=1Gi --min-instances=0 --max-instances=4 --concurrency=80 --timeout=300 \
  --update-labels="commit=${COMMIT}" \
  --allow-unauthenticated "${NET_ARGS[@]}"

URL="$(gc run services describe "$SERVICE" --region="$REGION" --format='value(status.url)')"
step "เสร็จแล้ว"
echo "เปิดใช้งาน: $URL"
if [ -n "$NEW_ADMIN_PASS" ]; then
  echo "ผู้ดูแลคนแรก: ${ADMIN_USERNAME} / ${NEW_ADMIN_PASS}"
  echo "จดไว้แล้วเปลี่ยนรหัสหลังเข้าระบบ (ดูซ้ำได้ด้วย: gcloud secrets versions access latest --secret=${SERVICE}-admin-password)"
fi
