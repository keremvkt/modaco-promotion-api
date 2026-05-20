#!/usr/bin/env bash
# LocalStack init script. Runs once the LocalStack service is ready.
# Creates: S3 ingest bucket, SQS queues (chunk-queue + chunk-dlq + s3-events),
# DLQ redrive policy, and S3 -> SQS bucket notification.

set -euo pipefail

REGION="${AWS_DEFAULT_REGION:-us-east-1}"
ACCOUNT="000000000000"
BUCKET="modaco-ingest"

echo "[init] creating S3 bucket: $BUCKET"
awslocal s3 mb "s3://$BUCKET" || true

echo "[init] creating DLQ"
awslocal sqs create-queue --queue-name chunk-dlq >/dev/null

echo "[init] creating S3 events queue"
awslocal sqs create-queue --queue-name s3-events >/dev/null

DLQ_ARN="arn:aws:sqs:${REGION}:${ACCOUNT}:chunk-dlq"

# Use --cli-input-json to safely pass a nested JSON Attributes map. The
# --attributes shorthand mis-parses JSON values when shell-escaped.
echo "[init] creating chunk-queue with redrive policy"
awslocal sqs create-queue --cli-input-json "$(cat <<EOF
{
  "QueueName": "chunk-queue",
  "Attributes": {
    "RedrivePolicy": "{\"deadLetterTargetArn\":\"${DLQ_ARN}\",\"maxReceiveCount\":\"5\"}",
    "VisibilityTimeout": "300",
    "MessageRetentionPeriod": "1209600"
  }
}
EOF
)" >/dev/null

S3_EVENTS_ARN="arn:aws:sqs:${REGION}:${ACCOUNT}:s3-events"

echo "[init] configuring S3 -> SQS notification on $BUCKET"
awslocal s3api put-bucket-notification-configuration \
  --bucket "$BUCKET" \
  --notification-configuration "$(cat <<EOF
{
  "QueueConfigurations": [
    {
      "Id": "all-object-created",
      "QueueArn": "${S3_EVENTS_ARN}",
      "Events": ["s3:ObjectCreated:*"]
    }
  ]
}
EOF
)"

echo "[init] done."
