import { getStore } from '@netlify/blobs';
import { loadConfig } from '../core/config.mjs';
import { createMemoryRateLimitStore } from '../core/rate-limit.mjs';
import { handleUploadRequest } from '../core/handler.mjs';

function createNetlifyBlobsStore() {
  const fallback = createMemoryRateLimitStore();
  let store = null;
  try {
    store = getStore('lumina-rate-limit');
  } catch (err) {
    console.warn('[netlify-blobs] init fallback:', err?.message || err);
    return fallback;
  }

  return {
    async get(key) {
      try {
        const record = await store.get(key, { type: 'json' });
        if (!record) return null;
        if (record.expiresAt && Date.now() > record.expiresAt) {
          return null;
        }
        return record.value ?? null;
      } catch (err) {
        console.warn('[netlify-blobs] get fallback:', err?.message || err);
        return fallback.get(key);
      }
    },
    async put(key, value, ttlSeconds) {
      try {
        await store.setJSON(key, {
          value: String(value),
          expiresAt: Date.now() + ttlSeconds * 1000,
        });
      } catch (err) {
        console.warn('[netlify-blobs] put fallback:', err?.message || err);
        await fallback.put(key, value, ttlSeconds);
      }
    },
  };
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
