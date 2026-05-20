import { SQSClient } from '@aws-sdk/client-sqs';
import { env } from '@modaco/shared/env';

let client: SQSClient | undefined;

export function getSqs(): SQSClient {
  if (!client) {
    const isLocal = Boolean(env.AWS_ENDPOINT_URL);
    client = new SQSClient({
      region: env.AWS_REGION,
      endpoint: env.AWS_ENDPOINT_URL,
      ...(isLocal
        ? { credentials: { accessKeyId: 'test', secretAccessKey: 'test' } }
        : {}),
    });
  }
  return client;
}
