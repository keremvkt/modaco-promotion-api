import { HeadObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import type { S3Event } from 'aws-lambda';
import { getLogger } from '@modaco/shared/logger';
import { env } from '@modaco/shared/env';
import { getS3 } from '../aws/s3-client.js';
import { getSqs } from '../aws/sqs-client.js';
import {
  computeChunks,
  readHeader,
  type ChunkRange,
} from '../chunking/line-boundary.js';
import type { ChunkMessage } from '../types.js';

const log = getLogger().child({ module: 'splitter' });

export interface SplitterResult {
  fileId: string;
  totalChunks: number;
  fileSize: number;
}

export async function handler(event: S3Event): Promise<SplitterResult[]> {
  const results: SplitterResult[] = [];
  for (const record of event.Records) {
    const bucket = record.s3.bucket.name;
    const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    const fileId = record.s3.object.eTag ?? `${bucket}/${key}/${Date.now()}`;
    results.push(await processOne({ bucket, key, fileId }));
  }
  return results;
}

async function processOne(args: {
  bucket: string;
  key: string;
  fileId: string;
}): Promise<SplitterResult> {
  const s3 = getS3();

  const head = await s3.send(
    new HeadObjectCommand({ Bucket: args.bucket, Key: args.key }),
  );
  const fileSize = head.ContentLength;
  if (!fileSize || fileSize <= 0) {
    throw new Error(`empty or unknown content-length for ${args.bucket}/${args.key}`);
  }

  const peek = async (offset: number, length: number): Promise<Buffer> => {
    const end = offset + length - 1;
    const res = await s3.send(
      new GetObjectCommand({
        Bucket: args.bucket,
        Key: args.key,
        Range: `bytes=${offset}-${end}`,
      }),
    );
    if (!res.Body) return Buffer.alloc(0);
    const chunks: Buffer[] = [];
    for await (const c of res.Body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(c));
    }
    return Buffer.concat(chunks);
  };

  const { header, headerEndByte } = await readHeader(peek, fileSize);
  const chunks = await computeChunks({
    fileSize,
    headerEndByte,
    targetChunkBytes: env.CHUNK_TARGET_BYTES,
    peek,
  });

  log.info(
    {
      fileId: args.fileId,
      bucket: args.bucket,
      key: args.key,
      fileSize,
      headerEndByte,
      totalChunks: chunks.length,
    },
    'computed chunks',
  );

  await dispatchChunks({ ...args, header }, chunks);

  return { fileId: args.fileId, totalChunks: chunks.length, fileSize };
}

async function dispatchChunks(
  args: { bucket: string; key: string; fileId: string; header: string },
  chunks: ChunkRange[],
): Promise<void> {
  const sqs = getSqs();
  const queueUrl = env.CHUNK_QUEUE_URL;

  // SQS SendMessageBatch caps at 10 messages / ~256KB per batch.
  for (let i = 0; i < chunks.length; i += 10) {
    const slice = chunks.slice(i, i + 10);
    const entries = slice.map((c) => {
      const message: ChunkMessage = {
        fileId: args.fileId,
        bucket: args.bucket,
        key: args.key,
        chunkIndex: c.chunkIndex,
        totalChunks: chunks.length,
        startByte: c.startByte,
        endByte: c.endByte,
        header: args.header,
      };
      return {
        Id: String(c.chunkIndex),
        MessageBody: JSON.stringify(message),
      };
    });
    const result = await sqs.send(
      new SendMessageBatchCommand({ QueueUrl: queueUrl, Entries: entries }),
    );
    if (result.Failed && result.Failed.length > 0) {
      log.error({ failed: result.Failed }, 'sqs batch had failures');
      throw new Error(
        `failed to enqueue ${result.Failed.length} chunk(s) for file ${args.fileId}`,
      );
    }
  }
}
