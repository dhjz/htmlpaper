export const DEFAULT_CONFIG = {
  maxZipBytes: 3 * 1024 * 1024,       // 3 MB
  maxUnzippedBytes: 12 * 1024 * 1024, // 12 MB（防 Zip Bomb）
  maxFiles: 15,
  allowedExts: [
    '.html',
    '.css',
    '.js',
    '.json',
    '.svg',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.gif',
    '.ico',
    '.woff',
    '.woff2',
  ],
  rateLimitPerHour: 3,
  rateLimitPerDay: 10,
  allowedOrigins: '*',
  githubOwner: '',
  githubRepo: '',
  githubBaseBranch: 'main',
  githubToken: '',
  papersPrefix: 'papers',
};

function parsePositiveInt(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function parseExtList(val, fallback) {
  if (!val) return fallback;
  const list = String(val)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => (s.startsWith('.') ? s : `.${s}`));
  return list.length > 0 ? list : fallback;
}

/**
 * 从环境变量构建运行时配置，支持环境变量覆盖默认限额
 */
export function loadConfig(readEnv) {
  const get = (key) => {
    try {
      const v = readEnv(key);
      return v === undefined || v === null ? '' : String(v).trim();
    } catch {
      return '';
    }
  };

  const maxZipBytes = parsePositiveInt(get('MAX_ZIP_BYTES'), DEFAULT_CONFIG.maxZipBytes);
  const maxUnzippedBytes = parsePositiveInt(
    get('MAX_UNZIPPED_BYTES'),
    Math.max(DEFAULT_CONFIG.maxUnzippedBytes, maxZipBytes * 4)
  );

  return {
    maxZipBytes,
    maxUnzippedBytes,
    maxFiles: parsePositiveInt(get('MAX_FILES'), DEFAULT_CONFIG.maxFiles),
    allowedExts: parseExtList(get('ALLOWED_EXTS'), DEFAULT_CONFIG.allowedExts),
    rateLimitPerHour: parsePositiveInt(get('RATE_LIMIT_PER_HOUR'), DEFAULT_CONFIG.rateLimitPerHour),
    rateLimitPerDay: parsePositiveInt(get('RATE_LIMIT_PER_DAY'), DEFAULT_CONFIG.rateLimitPerDay),
    allowedOrigins: get('ALLOWED_ORIGINS') || DEFAULT_CONFIG.allowedOrigins,
    githubOwner: get('GITHUB_OWNER') || DEFAULT_CONFIG.githubOwner,
    githubRepo: get('GITHUB_REPO') || DEFAULT_CONFIG.githubRepo,
    githubBaseBranch: get('GITHUB_BASE_BRANCH') || DEFAULT_CONFIG.githubBaseBranch,
    githubToken: get('GITHUB_TOKEN') || DEFAULT_CONFIG.githubToken,
    papersPrefix: (get('PAPERS_PREFIX') || DEFAULT_CONFIG.papersPrefix).replace(/^\/+|\/+$/g, ''),
  };
}
