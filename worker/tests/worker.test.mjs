import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { loadConfig } from '../src/core/config.mjs';
import { parseAndValidateUpload, parseAndValidateZip, ValidationError } from '../src/core/zip-guard.mjs';
import { checkAndConsumeRateLimit } from '../src/core/rate-limit.mjs';
import { handleUploadRequest } from '../src/core/handler.mjs';

function makeStore() {
  const map = new Map();
  return {
    async get(k) {
      return map.get(k) ?? null;
    },
    async put(k, v) {
      map.set(k, String(v));
    },
  };
}

function getTestConfig(overrides = {}) {
  const base = loadConfig((k) => {
    const env = {
      GITHUB_OWNER: 'demo-user',
      GITHUB_REPO: 'htmlpaper',
      GITHUB_TOKEN: 'ghp_test_token',
      ALLOWED_ORIGINS: 'https://example.com',
      ...overrides,
    };
    return env[k];
  });
  return base;
}

test('parseAndValidateZip: 解压单层嵌套目录并提取 title 与 meta', () => {
  const config = getTestConfig();
  const zipBytes = zipSync({
    '__MACOSX/._index.html': strToU8('junk'),
    'ocean-glow/index.html': strToU8(
      '<!doctype html><html><head><title>深海微光</title><meta name="description" content="蓝色海浪"><meta name="keywords" content="自然微光,极简现代"></head><body></body></html>'
    ),
    'ocean-glow/style.css': strToU8('body{margin:0}'),
  });

  const result = parseAndValidateZip(zipBytes, config);
  assert.equal(result.slug, 'ocean-glow');
  assert.equal(result.name, '深海微光');
  assert.equal(result.desc, '蓝色海浪');
  assert.deepEqual(result.tags, ['自然微光', '极简现代']);
  assert.equal(result.files.length, 2);
  assert.ok(result.files.some((f) => f.path === 'index.html'));
  assert.ok(result.files.some((f) => f.path === 'style.css'));
});

test('parseAndValidateZip: 拦截缺少 index.html、危险路径、非法后缀与超文件数', () => {
  const config = getTestConfig();

  // 缺少 index.html
  assert.throws(
    () => parseAndValidateZip(zipSync({ 'app.js': strToU8('console.log(1)') }), config),
    (err) => err instanceof ValidationError && err.message.includes('index.html')
  );

  // 危险路径 ../
  assert.throws(
    () =>
      parseAndValidateZip(
        zipSync({
          'index.html': strToU8('<title>x</title>'),
          '../evil.js': strToU8('alert(1)'),
        }),
        config
      ),
    (err) => err instanceof ValidationError
  );

  // 非法后缀 .php
  assert.throws(
    () =>
      parseAndValidateZip(
        zipSync({
          'index.html': strToU8('<title>x</title>'),
          'shell.php': strToU8('<?php ?>'),
        }),
        config
      ),
    (err) => err instanceof ValidationError && err.message.includes('文件类型')
  );

  // 超过 15 个文件
  const many = { 'index.html': strToU8('<title>many</title>') };
  for (let i = 1; i <= 15; i++) {
    many[`f${i}.js`] = strToU8(`// ${i}`);
  }
  assert.throws(
    () => parseAndValidateZip(zipSync(many), config),
    (err) => err instanceof ValidationError && err.message.includes('文件数量')
  );
});

test('checkAndConsumeRateLimit: 按小时与按天严格限流', async () => {
  const config = getTestConfig({ RATE_LIMIT_PER_HOUR: '2', RATE_LIMIT_PER_DAY: '5' });
  const store = makeStore();

  const r1 = await checkAndConsumeRateLimit(store, '1.2.3.4', config);
  const r2 = await checkAndConsumeRateLimit(store, '1.2.3.4', config);
  const r3 = await checkAndConsumeRateLimit(store, '1.2.3.4', config);

  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r3.allowed, false);

  // 不同 IP 互不干扰
  const rOther = await checkAndConsumeRateLimit(store, '5.6.7.8', config);
  assert.equal(rOther.allowed, true);
});

test('handleUploadRequest: 完整模拟上传创建 PR 与第 4 次限流 429', async () => {
  const config = getTestConfig({ RATE_LIMIT_PER_HOUR: '3', RATE_LIMIT_PER_DAY: '10' });
  const store = makeStore();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/contents/papers/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    }
    if (u.includes('/git/ref/heads/main')) {
      return new Response(JSON.stringify({ object: { sha: 'base-commit-sha' } }), { status: 200 });
    }
    if (u.includes('/git/commits/base-commit-sha')) {
      return new Response(JSON.stringify({ tree: { sha: 'base-tree-sha' } }), { status: 200 });
    }
    if (u.endsWith('/git/blobs')) {
      return new Response(JSON.stringify({ sha: 'blob-sha-' + Math.random().toString(36).slice(2, 6) }), {
        status: 201,
      });
    }
    if (u.endsWith('/git/trees')) {
      return new Response(JSON.stringify({ sha: 'new-tree-sha' }), { status: 201 });
    }
    if (u.endsWith('/git/commits')) {
      return new Response(JSON.stringify({ sha: 'new-commit-sha' }), { status: 201 });
    }
    if (u.endsWith('/git/refs') && opts.method === 'POST') {
      return new Response(JSON.stringify({ ref: 'refs/heads/upload/test' }), { status: 201 });
    }
    if (u.endsWith('/pulls') && opts.method === 'POST') {
      return new Response(
        JSON.stringify({ number: 42, html_url: 'https://github.com/demo-user/htmlpaper/pull/42' }),
        { status: 201 }
      );
    }
    throw new Error('Unexpected fetch URL: ' + u);
  };

  try {
    // 1. /api/health
    const healthRes = await handleUploadRequest(
      new Request('https://api.example.com/api/health', {
        headers: { Origin: 'https://example.com' },
      }),
      { config, rateLimitStore: store, clientIp: '9.9.9.9' }
    );
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.limits.maxFiles, 15);

    // 2. 连续上传 3 次成功，第 4 次触发 429
    const zipBytes = zipSync({
      'index.html': strToU8('<!doctype html><title>星河</title><body></body>'),
    });

    for (let i = 1; i <= 4; i++) {
      const form = new FormData();
      form.append('file', new Blob([zipBytes], { type: 'application/zip' }), 'star-river.zip');
      form.append('slug', `star-river-${i}`);
      form.append('name', `星河 ${i}`);
      form.append('tags', '星空宇宙');

      const res = await handleUploadRequest(
        new Request('https://api.example.com/api/upload', {
          method: 'POST',
          headers: { Origin: 'https://example.com' },
          body: form,
        }),
        { config, rateLimitStore: store, clientIp: '9.9.9.9' }
      );

      if (i <= 3) {
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.equal(body.ok, true);
        assert.equal(body.data.prNumber, 42);
      } else {
        assert.equal(res.status, 429);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('parseAndValidateUpload: 直接上传单 HTML 文件自动命名为 index.html 并提取元信息', () => {
  const config = getTestConfig();
  const htmlBytes = strToU8(
    '<!doctype html><html><head><title>极简星光</title><meta name="description" content="单文件星空"><meta name="keywords" content="星空宇宙,极简现代"></head><body></body></html>'
  );

  const result = parseAndValidateUpload(htmlBytes, config, {
    fileName: 'Minimal-Star.html',
    mimeType: 'text/html',
  });

  assert.equal(result.slug, 'minimal-star');
  assert.equal(result.name, '极简星光');
  assert.equal(result.desc, '单文件星空');
  assert.deepEqual(result.tags, ['星空宇宙', '极简现代']);
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].path, 'index.html');
});

test('handleUploadRequest: 直接上传单 HTML 创建 PR（自动存为 papers/<slug>/index.html）', async () => {
  const config = getTestConfig();
  const store = makeStore();
  const committedTreePaths = [];

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/contents/papers/')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    }
    if (u.includes('/git/ref/heads/main')) {
      return new Response(JSON.stringify({ object: { sha: 'base-commit' } }), { status: 200 });
    }
    if (u.includes('/git/commits/base-commit')) {
      return new Response(JSON.stringify({ tree: { sha: 'base-tree' } }), { status: 200 });
    }
    if (u.endsWith('/git/blobs')) {
      return new Response(JSON.stringify({ sha: 'blob-sha' }), { status: 201 });
    }
    if (u.endsWith('/git/trees')) {
      const parsedBody = JSON.parse(opts.body);
      for (const item of parsedBody.tree) committedTreePaths.push(item.path);
      return new Response(JSON.stringify({ sha: 'new-tree' }), { status: 201 });
    }
    if (u.endsWith('/git/commits')) {
      return new Response(JSON.stringify({ sha: 'new-commit' }), { status: 201 });
    }
    if (u.endsWith('/git/refs')) {
      return new Response(JSON.stringify({ ref: 'refs/heads/upload/test' }), { status: 201 });
    }
    if (u.endsWith('/pulls')) {
      return new Response(
        JSON.stringify({ number: 99, html_url: 'https://github.com/demo-user/htmlpaper/pull/99' }),
        { status: 201 }
      );
    }
    throw new Error('Unexpected fetch URL: ' + u);
  };

  try {
    const form = new FormData();
    form.append(
      'file',
      new Blob(['<!doctype html><title>单文件流光</title><body></body>'], { type: 'text/html' }),
      'Fluid-Glow.html'
    );

    const res = await handleUploadRequest(
      new Request('https://api.example.com/api/upload', {
        method: 'POST',
        headers: { Origin: 'https://example.com' },
        body: form,
      }),
      { config, rateLimitStore: store, clientIp: '8.8.8.8' }
    );

    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.data.slug, 'fluid-glow');
    assert.deepEqual(committedTreePaths, ['papers/fluid-glow/index.html']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
