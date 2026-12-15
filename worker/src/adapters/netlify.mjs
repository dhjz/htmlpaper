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
    try {
      if (typeof Netlify !== 'undefined' && typeof Netlify.env?.get === 'function') {
        const netlifyVal = Netlify.env.get(key);
        if (netlifyVal !== undefined && netlifyVal !== null && netlifyVal !== '') {
          return netlifyVal;
        }
      }
    } catch (err) {
      console.warn(`[netlify-env] Netlify.env.get(${key}) failed:`, err?.message || err);
    }
    return typeof process !== 'undefined' ? process.env?.[key] : undefined;
  });

  console.log(
    `[netlify-env] owner=${Boolean(config.githubOwner)} repo=${Boolean(config.githubRepo)} token=${Boolean(config.githubToken)} branch=${config.githubBaseBranch}`
  );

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
