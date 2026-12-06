#!/usr/bin/env bash
# One-time setup for the S3 media bucket (docs/S3-MEDIA.md, step 2).
#
# Run on your own machine with an ADMIN AWS profile, not the upload key:
#   AWS_PROFILE=admin scripts/s3/bootstrap-media-bucket.sh sharmeats-media-prod eu-central-1
#
# Safe to re-run: every step creates the resource or overwrites it with the same settings.
# It does not create access keys or the CloudFront distribution; the script prints those
# steps at the end.
set -euo pipefail

usage="usage: bootstrap-media-bucket.sh <bucket> <region>"
BUCKET="${1:?$usage}"
REGION="${2:?$usage}"
USER_NAME="${MEDIA_UPLOAD_USER:-sharmeats-media-upload}"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [[ ! "$BUCKET" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]]; then
  echo "Bucket name: lowercase letters, digits and hyphens only (no dots)." >&2
  exit 1
fi

echo "AWS account: $(aws sts get-caller-identity --query Account --output text)"

if aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  echo "Bucket $BUCKET exists; applying settings."
elif [[ "$REGION" == "us-east-1" ]]; then
  aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null
else
  aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" \
    --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
fi

# Private: nothing is public through S3 itself; CloudFront serves places/.
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-ownership-controls --bucket "$BUCKET" \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
# Browsers on the dashboards PUT straight to the presigned URL.
aws s3api put-bucket-cors --bucket "$BUCKET" --cors-configuration "file://$HERE/cors.json"
# uploads/ is staging: anything not confirmed within a day is deleted.
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" \
  --lifecycle-configuration "file://$HERE/lifecycle.json"

sed "s/__BUCKET__/$BUCKET/g" "$HERE/iam-media-upload-policy.json" >"$WORK/policy.json"
aws iam get-user --user-name "$USER_NAME" >/dev/null 2>&1 || aws iam create-user --user-name "$USER_NAME" >/dev/null
aws iam put-user-policy --user-name "$USER_NAME" --policy-name sharmeats-media-upload \
  --policy-document "file://$WORK/policy.json"

cat <<EOF

Done. Bucket $BUCKET ($REGION) is private and encrypted, accepts browser uploads from the
dashboards, and empties uploads/ after a day. IAM user $USER_NAME can stage uploads and
publish to places/, nothing else.

Next (docs/S3-MEDIA.md, steps 3 to 5):
  1. CloudFront: create a distribution for this bucket with Origin Access Control, then put
     scripts/s3/cloudfront-bucket-policy.json on the bucket (fill in the account and
     distribution ids).
  2. Create an access key for $USER_NAME (IAM > Users > $USER_NAME > Security credentials).
     Put it in supabase/functions/.env with the bucket, region and CloudFront domain.
  3. supabase secrets set --env-file supabase/functions/.env
     supabase functions deploy media-upload
EOF
