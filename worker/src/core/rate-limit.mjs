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

function getBucketKeys() {
  const nowSec = Math.floor(Date.now() / 1000);
  const hourBucket = Math.floor(nowSec / 3600);
  const dayBucket = Math.floor(nowSec / 86400);
  return {
    nowSec,
    hourKey: `rl:global:h:${hourBucket}`,
    dayKey: `rl:global:d:${dayBucket}`,
  };
}

/**
 * 检查全站全局小时/天双窗口限流（不区分用户）
 */
export async function checkRateLimit(store, config) {
  const { nowSec, hourKey, dayKey } = getBucketKeys();
  const [hourRaw, dayRaw] = await Promise.all([store.get(hourKey), store.get(dayKey)]);
  const hourCount = Number(hourRaw || '0') || 0;
  const dayCount = Number(dayRaw || '0') || 0;

  if (hourCount >= config.rateLimitPerHour) {
    const retryAfter = 3600 - (nowSec % 3600);
    return {
      allowed: false,
      retryAfterSeconds: retryAfter,
      reason: `全站每小时投稿已达上限（每小时最多 ${config.rateLimitPerHour} 次），请在 ${Math.ceil(retryAfter / 60)} 分钟后再试`,
      hourCount,
      dayCount,
      remainingHour: 0,
      remainingDay: Math.max(0, config.rateLimitPerDay - dayCount),
    };
  }

  if (dayCount >= config.rateLimitPerDay) {
    const retryAfter = 86400 - (nowSec % 86400);
    return {
      allowed: false,
      retryAfterSeconds: retryAfter,
      reason: `全站今日投稿已达上限（每日最多 ${config.rateLimitPerDay} 次），请明天再试`,
      hourCount,
      dayCount,
      remainingHour: 0,
      remainingDay: 0,
    };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    hourCount,
    dayCount,
    remainingHour: Math.max(0, config.rateLimitPerHour - hourCount),
    remainingDay: Math.max(0, config.rateLimitPerDay - dayCount),
  };
}

/**
 * 扣减全站全局投稿配额（在文件校验通过后调用）
 */
export async function consumeRateLimit(store, config) {
  const { hourKey, dayKey } = getBucketKeys();
  const [hourRaw, dayRaw] = await Promise.all([store.get(hourKey), store.get(dayKey)]);
  const nextHour = (Number(hourRaw || '0') || 0) + 1;
  const nextDay = (Number(dayRaw || '0') || 0) + 1;

  await Promise.all([
    store.put(hourKey, String(nextHour), 3600 + 60),
    store.put(dayKey, String(nextDay), 86400 + 300),
  ]);

  return {
    remainingHour: Math.max(0, config.rateLimitPerHour - nextHour),
    remainingDay: Math.max(0, config.rateLimitPerDay - nextDay),
  };
}

export async function checkAndConsumeRateLimit(store, _ip, config) {
  const status = await checkRateLimit(store, config);
  if (!status.allowed) return status;
  const after = await consumeRateLimit(store, config);
  return {
    allowed: true,
    retryAfterSeconds: 0,
    ...after,
  };
}
