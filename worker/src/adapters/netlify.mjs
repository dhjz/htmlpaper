import { getStore } from '@netlify/blobs';
import { loadConfig } from '../core/config.mjs';
import { createMemoryRateLimitStore } from '../core/rate-limit.mjs';
import { handleUploadRequest } from '../core/handler.mjs';

function createNetlifyBlobsStore() {
  try {
    const store = getStore('lumina-rate-limit');
    return {
      async get(key) {
        const record = await store.get(key, { type: 'json' });
        if (!record) return null;
        if (record.expiresAt && Date.now() > record.expiresAt) {
          return null;
        }
        return record.value ?? null;
      },
      async put(key, value, ttlSeconds) {
        await store.setJSON(key, {
          value: String(value),
          expiresAt: Date.now() + ttlSeconds * 1000,
        });
      },
    };
  } catch {
    // 本地未启用 Netlify Blobs 时优雅降级为内存存储
    return createMemoryRateLimitStore();
  }
}

export default async function netlifyHandler(request, context) {
  const config = loadConfig((key) => {
    if (typeof Netlify !== 'undefined' && Netlify.env?.get) {
      return Netlify.env.get(key);
    }
    return process.env[key];
  });

  const rateLimitStore = createNetlifyBlobsStore();
  const clientIp =
    context?.ip ||
    request.headers.get('x-nf-client-connection-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';

  return handleUploadRequest(request, {
    config,
    rateLimitStore,
    clientIp,
  });
}
