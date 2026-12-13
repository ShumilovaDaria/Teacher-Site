'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { createSnapshot, prepareGitHubMode } = require('../scripts/snapshot');

test('Снимок сохраняет медиа и остаётся прежним при незавершённом обновлении', async (t) => {
  const output = path.join(__dirname, 'output');
  await fs.mkdir(output, { recursive: true });
  const root = await fs.mkdtemp(path.join(output, 'snapshot-'));
  t.after(async () => {
    const relative = path.relative(output, await fs.realpath(root));
    if (/^snapshot-[a-zA-Z0-9]+$/.test(relative)) await fs.rm(root, { force: true, recursive: true });
  });
  await fs.mkdir(path.join(root, 'content'));

  const bucketPath = '/storage/v1/object/public/media/';
  const requests = [];
  let published;
  const server = http.createServer((req, res) => {
    requests.push(req);
    if (req.url === '/rest/v1/site_content?id=eq.1&select=data') {
      res.end(JSON.stringify([{ data: published }]));
    } else if (req.url === bucketPath + 'uploads/photo.jpg') {
      res.end('photo data');
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const photo = base + bucketPath + 'uploads/photo.jpg';
  const config = { supabaseUrl: base, supabaseKey: 'sb_publishable_test', bucket: 'media' };
  published = {
    hero: { photo: { src: photo }, kicker: 'Первая версия' },
    sections: [{ items: [{ url: photo + '#sample' }, { url: 'https://other.example/site.pdf' }] }]
  };

  assert.equal(await createSnapshot(root, config), 1);
  const snapshotFile = path.join(root, 'content/snapshot.json');
  const raw = await fs.readFile(snapshotFile, 'utf8');
  const snapshot = JSON.parse(raw);
  const mirrored = snapshot.hero.photo.src;
  assert.match(mirrored, /^assets\/snapshot\/[a-f0-9]+\.jpg$/);
  assert.equal(await fs.readFile(path.join(root, mirrored), 'utf8'), 'photo data');
  assert.equal(snapshot.sections[0].items[0].url, mirrored + '#sample');
  assert.equal(snapshot.sections[0].items[1].url, 'https://other.example/site.pdf');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].headers.apikey, config.supabaseKey);
  assert.equal(requests[0].headers.authorization, undefined);
  assert.equal(requests[1].headers.apikey, undefined);

  published.hero.kicker = 'Вторая версия';
  published.sections[0].items.push({ url: base + bucketPath + 'uploads/missing.mp4' });
  await assert.rejects(createSnapshot(root, config), /HTTP 404/);
  assert.equal(await fs.readFile(snapshotFile, 'utf8'), raw);
  assert.deepEqual(await fs.readdir(path.join(root, 'content')), ['snapshot.json']);

  published.sections[0].items.pop();
  await createSnapshot(root, config);
  assert.equal(JSON.parse(await fs.readFile(snapshotFile, 'utf8')).hero.kicker, 'Вторая версия');
  await prepareGitHubMode(root, config, { owner: 'teacher', repo: 'site' });
  assert.equal(await fs.readFile(path.join(root, 'content/default.json'), 'utf8'), await fs.readFile(snapshotFile, 'utf8'));
  const { SITE_CONFIG } = require('node:vm').runInNewContext(
    (await fs.readFile(path.join(root, 'config.js'), 'utf8')) + '\nwindow;', { window: {} }
  );
  assert.equal(SITE_CONFIG.supabaseUrl, '');
  assert.equal(SITE_CONFIG.supabaseKey, '');
  assert.equal(SITE_CONFIG.github.owner, 'teacher');
  assert.equal(SITE_CONFIG.github.repo, 'site');
  assert.equal(SITE_CONFIG.github.branch, 'main');
});
