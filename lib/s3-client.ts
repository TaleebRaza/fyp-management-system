import { S3Client } from '@aws-sdk/client-s3';
import { recordTestTiming, testTimingsEnabled } from './testTimings';

const accountId = process.env.R2_ACCOUNT_ID;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
const storageEndpoint = process.env.STORAGE_S3_ENDPOINT;

export const BUCKET_NAME = process.env.R2_BUCKET_NAME || '';

function assertStorageConfigured() {
  if ((!storageEndpoint && !accountId) || !accessKeyId || !secretAccessKey || !BUCKET_NAME) {
    throw new Error('R2 storage is not configured.');
  }
}

const storageClient = new S3Client({
  region: storageEndpoint ? (process.env.STORAGE_S3_REGION || 'us-east-1') : 'auto',
  endpoint: storageEndpoint || `https://${accountId || 'invalid'}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: accessKeyId || 'invalid',
    secretAccessKey: secretAccessKey || 'invalid',
  },
  forcePathStyle: true,
});

const s3Client = new Proxy(storageClient, {
  get(target, property, receiver) {
    if (property === 'send') {
      return (...args: unknown[]) => {
        assertStorageConfigured();
        const send = () => Reflect.apply(target.send, target, args);
        if (!testTimingsEnabled) return send();
        const started = performance.now();
        const commandName = (args[0] as { constructor?: { name?: string } } | undefined)?.constructor?.name;
        const record = () => {
          const elapsed = performance.now() - started;
          recordTestTiming('storage', elapsed);
          switch (commandName) {
            case 'HeadObjectCommand': recordTestTiming('storageHead', elapsed); break;
            case 'GetObjectCommand': recordTestTiming('storageGet', elapsed); break;
            case 'CopyObjectCommand': recordTestTiming('storageCopy', elapsed); break;
            case 'DeleteObjectCommand': recordTestTiming('storageDelete', elapsed); break;
          }
        };
        // Presigning does not call send(). Count SDK sends, not middleware resolution.
        const callback = args.at(-1);
        if (typeof callback === 'function') {
          args[args.length - 1] = (...values: unknown[]) => { record(); return Reflect.apply(callback, undefined, values); };
          try { return send(); } catch (error) { record(); throw error; }
        }
        try { return Promise.resolve(send()).finally(record); }
        catch (error) { record(); throw error; }
      };
    }
    return Reflect.get(target, property, receiver);
  },
}) as S3Client;

export function getS3Client() {
  assertStorageConfigured();
  return s3Client;
}

// 9.5 GB limit (Leaves a 500MB safety buffer before the 10GB free tier billing threshold)
export const MAX_STORAGE_BYTES = 9.5 * 1024 * 1024 * 1024;
