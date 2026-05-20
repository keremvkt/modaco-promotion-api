import { S3Client } from '@aws-sdk/client-s3';
import { env } from '@modaco/shared/env';

let client: S3Client | undefined;

export function getS3(): S3Client {
  if (!client) {
    const isLocal = Boolean(env.AWS_ENDPOINT_URL);
    client = new S3Client({
      region: env.AWS_REGION,
      endpoint: env.AWS_ENDPOINT_URL,
      forcePathStyle: isLocal,
      // AWS SDK v3 (post-2025) enables CRC32 checksum validation on responses
      // by default. LocalStack S3 sometimes returns a different checksum than
      // the SDK computes, causing spurious "Checksum mismatch" errors. We
      // relax validation in local mode only.
      ...(isLocal
        ? {
            credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
            requestChecksumCalculation: 'WHEN_REQUIRED' as const,
            responseChecksumValidation: 'WHEN_REQUIRED' as const,
          }
        : {}),
    });
  }
  return client;
}
