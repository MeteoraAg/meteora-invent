import 'server-only';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export class StorageNotConfiguredError extends Error {}

let client: S3Client | undefined;

function readConfig() {
  const { S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_PUBLIC_URL } =
    process.env;
  if (!S3_ENDPOINT || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY || !S3_PUBLIC_URL) {
    throw new StorageNotConfiguredError(
      'Set the S3 variables of .env.example to store token metadata'
    );
  }
  client ??= new S3Client({
    endpoint: S3_ENDPOINT,
    region: 'auto',
    forcePathStyle: true,
    credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
  });
  return { client, bucket: S3_BUCKET, publicUrl: S3_PUBLIC_URL.replace(/\/$/, '') };
}

/** Stores an object that never changes and returns its public URL. */
export async function store(key: string, body: Uint8Array | string, contentType: string) {
  const { client, bucket, publicUrl } = readConfig();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: 'public, max-age=31536000, immutable',
    })
  );
  return `${publicUrl}/${key}`;
}
