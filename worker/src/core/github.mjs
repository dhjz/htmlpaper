const GITHUB_API = 'https://api.github.com';

export class GitHubApiError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
  }
}

/**
 * 分块将 Uint8Array 转为 Base64，避免大数组展开导致栈溢出
 */
export function uint8ToBase64(bytes) {
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + CHUNK_SIZE);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function ghFetch(config, path, options = {}) {
  const url = `${GITHUB_API}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${config.githubToken}`,
      'User-Agent': 'Lumina-Wall-Upload-Worker/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });

  if (options.allow404 && res.status === 404) {
    return { status: 404, data: null };
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }

  if (!res.ok) {
    const msg = data?.message || `GitHub API 请求失败 (${res.status})`;
    throw new GitHubApiError(msg, res.status >= 500 ? 502 : res.status);
  }
  return { status: res.status, data };
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * 通过 GitHub Git Data API 原子提交壁纸目录并创建 Pull Request
 */
export async function submitWallpaperPR(config, payload) {
  const { githubOwner: owner, githubRepo: repo, githubBaseBranch: baseBranch, papersPrefix } = config;
  const missing = [];
  if (!owner) missing.push('GITHUB_OWNER');
  if (!repo) missing.push('GITHUB_REPO');
  if (!config.githubToken) missing.push('GITHUB_TOKEN');
  if (missing.length > 0) {
    throw new GitHubApiError(`服务端未配置环境变量: ${missing.join(', ')}`, 500);
  }

  const { slug, name, desc, tags, files, totalBytes, clientIp } = payload;

  // 1. 检查目标目录是否已存在于主分支
  const existing = await ghFetch(
    config,
    `/repos/${owner}/${repo}/contents/${encodeURIComponent(papersPrefix)}/${encodeURIComponent(slug)}?ref=${encodeURIComponent(baseBranch)}`,
    { allow404: true }
  );
  if (existing.status !== 404) {
    throw new GitHubApiError(`目录 "${papersPrefix}/${slug}" 已存在，请更换壁纸英文目录标识（slug）`, 409);
  }

  // 2. 获取 base 分支最新 commit 与 tree
  const refRes = await ghFetch(
    config,
    `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`
  );
  const baseCommitSha = refRes.data?.object?.sha;
  if (!baseCommitSha) {
    throw new GitHubApiError(`未找到基准分支 ${baseBranch}`, 500);
  }

  const commitRes = await ghFetch(
    config,
    `/repos/${owner}/${repo}/git/commits/${baseCommitSha}`
  );
  const baseTreeSha = commitRes.data?.tree?.sha;

  // 3. 并发上传每个文件为 Git Blob（限制并发数防止触发二级限流）
  const blobEntries = await mapWithConcurrency(files, 5, async (file) => {
    const blobRes = await ghFetch(config, `/repos/${owner}/${repo}/git/blobs`, {
      method: 'POST',
      body: JSON.stringify({
        content: uint8ToBase64(file.bytes),
        encoding: 'base64',
      }),
    });
    return {
      path: `${papersPrefix}/${slug}/${file.path}`,
      mode: '100644',
      type: 'blob',
      sha: blobRes.data.sha,
    };
  });

  // 4. 创建 Tree 与 Commit
  const treeRes = await ghFetch(config, `/repos/${owner}/${repo}/git/trees`, {
    method: 'POST',
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: blobEntries,
    }),
  });

  const commitMessage = `feat(wallpaper): submit ${name} (${slug})`;
  const newCommitRes = await ghFetch(config, `/repos/${owner}/${repo}/git/commits`, {
    method: 'POST',
    body: JSON.stringify({
      message: commitMessage,
      tree: treeRes.data.sha,
      parents: [baseCommitSha],
    }),
  });

  // 5. 创建新分支并开启 Pull Request
  const branchName = `upload/${slug}-${Date.now().toString(36)}`;
  await ghFetch(config, `/repos/${owner}/${repo}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({
      ref: `refs/heads/${branchName}`,
      sha: newCommitRes.data.sha,
    }),
  });

  const fileListMd = files.map((f) => `- \`${papersPrefix}/${slug}/${f.path}\` (${f.bytes.byteLength} B)`).join('\n');
  const prBody = [
    `### 社区壁纸投稿：${name}`,
    '',
    `- **目录路径**：\`${papersPrefix}/${slug}/\``,
    `- **标签**：${tags.join('、')}`,
    `- **文件数**：${files.length} 个（解压总计 ${(totalBytes / 1024).toFixed(1)} KB）`,
    desc ? `- **简介**：${desc}` : '',
    `- **提交来源**：\`${clientIp || 'unknown'}\``,
    '',
    '#### 包含文件清单',
    fileListMd,
    '',
    '> 合并此 PR 后，GitHub Actions 将自动运行 `node build-data.mjs` 同步更新 `data.json`。',
  ]
    .filter(Boolean)
    .join('\n');

  const prRes = await ghFetch(config, `/repos/${owner}/${repo}/pulls`, {
    method: 'POST',
    body: JSON.stringify({
      title: `feat(wallpaper): 新增壁纸「${name}」(${slug})`,
      head: branchName,
      base: baseBranch,
      body: prBody,
    }),
  });

  return {
    slug,
    name,
    branch: branchName,
    prNumber: prRes.data.number,
    prUrl: prRes.data.html_url,
    fileCount: files.length,
  };
}
