import { loadConfig } from '../core/config.mjs';
import { createMemoryRateLimitStore } from '../core/rate-limit.mjs';
import { handleUploadRequest } from '../core/handler.mjs';

function createCloudflareKvStore(kvNamespace) {
  if (!kvNamespace) {
    return createMemoryRateLimitStore();
  }
  return {
    async get(key) {
      return kvNamespace.get(key);
    },
    async put(key, value, ttlSeconds) {
      await kvNamespace.put(key, String(value), {
        expirationTtl: Math.max(60, Math.floor(ttlSeconds)),
      });
    },
  };
}

export default {
  async fetch(request, env) {
    const config = loadConfig((key) => env?.[key]);
    const rateLimitStore = createCloudflareKvStore(env?.RATE_LIMIT_KV);
    const clientIp =
      request.headers.get('CF-Connecting-IP') ||
      request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
      'unknown';

    return handleUploadRequest(request, {
      config,
      rateLimitStore,
      clientIp,
    });
  },
};
