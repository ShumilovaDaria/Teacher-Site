// Обновляет статическую копию сайта из публичного API Supabase.
'use strict';
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MEDIA_TIMEOUT_MS = 120000;
const FILE_EXTENSION = /\.(?:avif|gif|jpe?g|png|webp|bmp|ico|mp4|m4v|mov|webm|ogv|mp3|wav|ogg|m4a|pdf|docx?|pptx?|xlsx?|odt|ods|odp|txt|zip)$/i;

async function get(url, timeout, headers) {
  const response = await fetch(url, {
    headers, redirect: 'error', signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} (${url.pathname})`);
  return response;
}

async function createSnapshot(root, config) {
  const { supabaseUrl, supabaseKey } = config || {};
  if (!supabaseUrl || !/^(?:sb_publishable_|eyJ)/.test(supabaseKey)) {
    throw new Error('В config.js нужны URL проекта и публичный ключ Supabase.');
  }
  const base = new URL(supabaseUrl.replace(/\/+$/, '') + '/');
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === '127.0.0.1')) {
    throw new Error('Для Supabase требуется HTTPS (HTTP доступен для локального теста).');
  }
  const headers = { apikey: supabaseKey, Accept: 'application/json' };
  if (!supabaseKey.startsWith('sb_publishable_')) {
    const claims = JSON.parse(Buffer.from(supabaseKey.split('.')[1], 'base64url'));
    if (claims.role !== 'anon') throw new Error('Допустим только публичный ключ anon.');
    headers.Authorization = 'Bearer ' + supabaseKey;
  }
  const apiUrl = new URL('rest/v1/site_content?id=eq.1&select=data', base);
  const response = await get(apiUrl, 15000, headers);
  const rows = await response.json();
  const data = rows?.[0]?.data;
  if (!data?.hero || !Array.isArray(data.sections)) {
    throw new Error('В базе нет содержимого сайта для копирования.');
  }

  const mediaPrefix = new URL('storage/v1/object/public/' + encodeURIComponent(config.bucket || 'media') + '/', base);
  const stagedFiles = new Set();
  const mediaUrls = new Map();
  const contentDir = path.resolve(root, 'content');
  const stage = await fs.mkdtemp(path.join(contentDir, '.snapshot-'));
  const stageRelative = path.relative(contentDir, await fs.realpath(stage));
  if (!/^\.snapshot-[a-zA-Z0-9]+$/.test(stageRelative)) {
    throw new Error('Временная папка вышла за пределы content.');
  }

  async function mirror(url) {
    url.hash = '';
    const key = url.href;
    if (mediaUrls.has(key)) return mediaUrls.get(key);

    const extension = FILE_EXTENSION.exec(url.pathname)?.[0].toLowerCase();
    if (!extension) throw new Error(`Тип файла не подходит для публикации (${url.pathname})`);
    const media = await get(url, MEDIA_TIMEOUT_MS);
    if (Number(media.headers.get('content-length')) > MAX_FILE_BYTES) {
      throw new Error(`Файл превышает лимит 50 МБ (${url.pathname})`);
    }
    const bytes = Buffer.from(await media.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_FILE_BYTES) {
      throw new Error(`Недопустимый размер файла (${url.pathname})`);
    }
    const name = createHash('sha256').update(bytes).digest('hex') + extension;
    if (!stagedFiles.has(name)) {
      await fs.writeFile(path.join(stage, name), bytes);
      stagedFiles.add(name);
    }
    const localPath = 'assets/snapshot/' + name;
    mediaUrls.set(key, localPath);
    return localPath;
  }

  async function copyMedia(value) {
    if (typeof value === 'string') {
      if (!/^https?:\/\//i.test(value)) return value;
      const url = URL.parse(value);
      if (!url || url.origin !== mediaPrefix.origin || !url.pathname.startsWith(mediaPrefix.pathname)) return value;
      const fragment = url.hash;
      return (await mirror(url)) + fragment;
    }
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) value[key] = await copyMedia(value[key]);
    }
    return value;
  }

  try {
    await copyMedia(data);
    const stagedContent = path.join(stage, 'snapshot.json');
    await fs.writeFile(stagedContent, JSON.stringify(data, null, 2) + '\n');
    const mediaDir = path.resolve(root, 'assets', 'snapshot');
    if (stagedFiles.size) await fs.mkdir(mediaDir, { recursive: true });
    for (const name of stagedFiles) await fs.rename(path.join(stage, name), path.join(mediaDir, name));
    // Новая версия JSON становится видна только после записи всех файлов.
    await fs.rename(stagedContent, path.join(contentDir, 'snapshot.json'));
    return stagedFiles.size;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

if (require.main === module) {
  (async () => {
    const window = {};
    vm.runInNewContext(await fs.readFile(path.join(ROOT, 'config.js'), 'utf8'), { window });
    const [option, owner, repo, ...extra] = process.argv.slice(2);
    if (option && (option !== '--migrate-to-github' || !/^[\w-]+$/.test(owner || '') ||
        !/^[\w.-]+$/.test(repo || '') || extra.length)) {
      throw new Error('Для переноса укажите --migrate-to-github ВЛАДЕЛЕЦ РЕПОЗИТОРИЙ.');
    }
    const count = await createSnapshot(ROOT, window.SITE_CONFIG);
    console.log(`Обновлён content/snapshot.json. Скопировано файлов: ${count}.`);
    if (option === '--migrate-to-github') {
      await prepareGitHubMode(ROOT, window.SITE_CONFIG, { owner, repo });
      console.log('Подготовлены config.js и content/default.json. Проверьте изменения перед публикацией.');
    }
  })().catch((error) => {
    console.error('Не удалось обновить статическую копию. ' + error.message);
    process.exitCode = 1;
  });
}

async function prepareGitHubMode(root, config, { owner, repo }) {
  const content = await fs.readFile(path.join(root, 'content/snapshot.json'), 'utf8');
  const data = JSON.parse(content);
  if (!data?.hero || !Array.isArray(data.sections)) throw new Error('Нет проверенной копии содержимого.');
  // Админка читает файл через GitHub Contents API в Base64.
  if (Buffer.byteLength(content) > 1024 * 1024) {
    throw new Error('JSON больше 1 МБ. Уберите из содержимого встроенные файлы и повторите перенос.');
  }
  const nextConfig = {
    supabaseUrl: '', supabaseKey: '', bucket: config.bucket || 'media', timeoutMs: config.timeoutMs || 5000,
    github: { owner, repo, branch: 'main' }
  };
  await fs.writeFile(path.join(root, 'content/default.json'), content);
  await fs.writeFile(path.join(root, 'config.js'), 'window.SITE_CONFIG = ' + JSON.stringify(nextConfig, null, 2) + ';\n');
}

module.exports = { createSnapshot, prepareGitHubMode };
