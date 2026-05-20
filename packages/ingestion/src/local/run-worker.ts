import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
} from '@aws-sdk/client-sqs';
import type { SQSEvent, SQSRecord } from 'aws-lambda';
import { getLogger } from '@modaco/shared/logger';
import { env } from '@modaco/shared/env';
import { closeDb } from '@modaco/shared/db';
import { closeRedis } from '@modaco/shared/cache';
import { getSqs } from '../aws/sqs-client.js';
import { handler as workerHandler } from '../handlers/worker.js';

const log = getLogger().child({ module: 'local/run-worker' });
let running = true;

async function pollOnce(): Promise<void> {
  const sqs = getSqs();
  const resp = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: env.CHUNK_QUEUE_URL,
      MaxNumberOfMessages: 1,
      WaitTimeSeconds: 20,
      VisibilityTimeout: 300,
    }),
  );

  const messages = resp.Messages ?? [];
  if (messages.length === 0) return;

  for (const m of messages) {
    if (!m.Body || !m.ReceiptHandle) continue;
    const sqsRecord: SQSRecord = {
      messageId: m.MessageId ?? 'local',
      receiptHandle: m.ReceiptHandle,
      body: m.Body,
      attributes: {
        ApproximateReceiveCount: m.Attributes?.ApproximateReceiveCount ?? '1',
        SentTimestamp: m.Attributes?.SentTimestamp ?? Date.now().toString(),
        SenderId: 'local',
        ApproximateFirstReceiveTimestamp:
          m.Attributes?.ApproximateFirstReceiveTimestamp ?? Date.now().toString(),
      },
      messageAttributes: {},
      md5OfBody: m.MD5OfBody ?? '',
      eventSource: 'aws:sqs',
      eventSourceARN: env.CHUNK_QUEUE_URL,
      awsRegion: env.AWS_REGION,
    };
    const event: SQSEvent = { Records: [sqsRecord] };

    try {
      const summary = await workerHandler(event);
      log.info({ summary }, 'worker handler completed');
      await sqs.send(
        new DeleteMessageCommand({
          QueueUrl: env.CHUNK_QUEUE_URL,
          ReceiptHandle: m.ReceiptHandle,
        }),
      );
    } catch (err) {
      log.error({ err, messageId: m.MessageId }, 'worker failure; visibility reset for retry');
      try {
        await sqs.send(
          new ChangeMessageVisibilityCommand({
            QueueUrl: env.CHUNK_QUEUE_URL,
            ReceiptHandle: m.ReceiptHandle,
            VisibilityTimeout: 5,
          }),
        );
      } catch (visErr) {
        log.warn({ err: visErr }, 'failed to reset visibility');
      }
    }
  }
}

async function main(): Promise<void> {
  log.info({ queueUrl: env.CHUNK_QUEUE_URL }, 'worker poller started');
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
  log.info('worker poller stopped');
}

process.on('SIGTERM', () => {
  running = false;
});
process.on('SIGINT', () => {
  running = false;
});

main().catch((err) => {
  log.fatal({ err }, 'worker poller crashed');
  process.exit(1);
});
