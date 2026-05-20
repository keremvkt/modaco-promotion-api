import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
} from '@aws-sdk/client-sqs';
import type { S3Event, S3EventRecord } from 'aws-lambda';
import { getLogger } from '@modaco/shared/logger';
import { env } from '@modaco/shared/env';
import { closeDb } from '@modaco/shared/db';
import { closeRedis } from '@modaco/shared/cache';
import { getSqs } from '../aws/sqs-client.js';
import { handler as splitterHandler } from '../handlers/splitter.js';

const log = getLogger().child({ module: 'local/run-splitter' });

let running = true;

async function pollOnce(): Promise<void> {
  const sqs = getSqs();
  const resp = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: env.S3_EVENT_QUEUE_URL,
      MaxNumberOfMessages: 1,
      WaitTimeSeconds: 20,
      VisibilityTimeout: 300,
    }),
  );

  const messages = resp.Messages ?? [];
  if (messages.length === 0) return;

  for (const m of messages) {
    if (!m.Body || !m.ReceiptHandle) continue;
    try {
      const payload = JSON.parse(m.Body);
      const s3Event = toS3Event(payload);
      if (!s3Event) {
        log.warn({ body: m.Body }, 'unrecognized S3 event payload, deleting');
      } else {
        const summary = await splitterHandler(s3Event);
        log.info({ summary }, 'splitter handler completed');
      }
      await sqs.send(
        new DeleteMessageCommand({
          QueueUrl: env.S3_EVENT_QUEUE_URL,
          ReceiptHandle: m.ReceiptHandle,
        }),
      );
    } catch (err) {
      log.error({ err }, 'splitter failure; leaving message for retry');
    }
  }
}

function toS3Event(payload: unknown): S3Event | null {
  // LocalStack publishes S3 notifications in standard S3 event JSON.
  // If wrapped (e.g., by SNS or test harness), unwrap one level.
  if (!payload || typeof payload !== 'object') return null;
  if ('Records' in (payload as Record<string, unknown>)) {
    return payload as S3Event;
  }
  if ('Message' in (payload as Record<string, unknown>)) {
    try {
      return JSON.parse((payload as { Message: string }).Message) as S3Event;
    } catch {
      return null;
    }
  }
  // Allow a tiny shape for the local trigger script:
  // { bucket, key, eTag, size }
  if (
    typeof (payload as { bucket?: string }).bucket === 'string' &&
    typeof (payload as { key?: string }).key === 'string'
  ) {
    const p = payload as { bucket: string; key: string; eTag?: string; size?: number };
    const record: S3EventRecord = {
      eventVersion: '2.1',
      eventSource: 'aws:s3',
      awsRegion: env.AWS_REGION,
      eventTime: new Date().toISOString(),
      eventName: 'ObjectCreated:Put',
      userIdentity: { principalId: 'local' },
      requestParameters: { sourceIPAddress: '127.0.0.1' },
      responseElements: {
        'x-amz-request-id': 'local',
        'x-amz-id-2': 'local',
      },
      s3: {
        s3SchemaVersion: '1.0',
        configurationId: 'local',
        bucket: {
          name: p.bucket,
          ownerIdentity: { principalId: 'local' },
          arn: `arn:aws:s3:::${p.bucket}`,
        },
        object: {
          key: p.key,
          size: p.size ?? 0,
          eTag: p.eTag ?? `${p.bucket}-${p.key}`,
          sequencer: '0',
        },
      },
    };
    return { Records: [record] };
  }
  return null;
}

async function main(): Promise<void> {
  log.info({ queueUrl: env.S3_EVENT_QUEUE_URL }, 'splitter poller started');
  while (running) {
    try {
      await pollOnce();
    } catch (err) {
      log.error({ err }, 'poll loop error');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  await closeDb();
  await closeRedis();
  log.info('splitter poller stopped');
}

process.on('SIGTERM', () => {
  running = false;
});
process.on('SIGINT', () => {
  running = false;
});

main().catch((err) => {
  log.fatal({ err }, 'splitter poller crashed');
  process.exit(1);
});
