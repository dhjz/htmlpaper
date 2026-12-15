// 进程内兜底限流存储（仅当未绑定 KV / Blobs 时用于本地调试）
const memoryStore = new Map();

export function createMemoryRateLimitStore() {
  return {
    async get(key) {
      const item = memoryStore.get(key);
      if (!item) return null;
      if (Date.now() > item.expiresAt) {
        memoryStore.delete(key);
        return null;
      }
      return item.value;
    },
    async put(key, value, ttlSeconds) {
      memoryStore.set(key, {
        value: String(value),
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
    },
  };
}

/**
 * 基于 KV 存储执行 IP 小时/天双窗口限流
 */
export async function checkAndConsumeRateLimit(store, ip, config) {
  const safeIp = String(ip || 'unknown').replace(/[^a-zA-Z0-9.:_-]/g, '_');
  const nowSec = Math.floor(Date.now() / 1000);
  const hourBucket = Math.floor(nowSec / 3600);
  const dayBucket = Math.floor(nowSec / 86400);

  const hourKey = `rl:h:${safeIp}:${hourBucket}`;
  const dayKey = `rl:d:${safeIp}:${dayBucket}`;

  const [hourRaw, dayRaw] = await Promise.all([store.get(hourKey), store.get(dayKey)]);
  const hourCount = Number(hourRaw || '0') || 0;
  const dayCount = Number(dayRaw || '0') || 0;

  if (hourCount >= config.rateLimitPerHour) {
    const retryAfter = 3600 - (nowSec % 3600);
    return {
      allowed: false,
      retryAfterSeconds: retryAfter,
      reason: `上传过于频繁，每小时最多提交 ${config.rateLimitPerHour} 次，请在 ${Math.ceil(retryAfter / 60)} 分钟后再试`,
      remainingHour: 0,
      remainingDay: Math.max(0, config.rateLimitPerDay - dayCount),
    };
  }

  if (dayCount >= config.rateLimitPerDay) {
    const retryAfter = 86400 - (nowSec % 86400);
    return {
      allowed: false,
      retryAfterSeconds: retryAfter,
      reason: `今日提交次数已达上限（每日最多 ${config.rateLimitPerDay} 次），请明天再试`,
      remainingHour: 0,
      remainingDay: 0,
    };
  }

  const nextHour = hourCount + 1;
  const nextDay = dayCount + 1;
  await Promise.all([
    store.put(hourKey, String(nextHour), 3600 + 60),
    store.put(dayKey, String(nextDay), 86400 + 300),
  ]);

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remainingHour: Math.max(0, config.rateLimitPerHour - nextHour),
    remainingDay: Math.max(0, config.rateLimitPerDay - nextDay),
  };
}
