// Build the standalone template first, then the regular viewer. Use a disposable DB and browser profiles.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = process.env.BIMBO_CLI || join(root, 'target/release/bimbo');
const dir = await mkdtemp(join(tmpdir(), 'bimbo-explore-'));
const db = ['--db', join(dir, 'test.db')];
const docId = 'explore';
const errors = [];
let server, browser;

function run(page, name, input = {}) {
  return page.evaluate(async ([name, input]) => {
    const ctx = document.modelContext;
    if (!ctx?.getTools || !ctx?.executeTool) return window.bimbo.agent.execute(name, input);
    const tool = (await ctx.getTools()).find((t) => t.name === name);
    if (!tool) throw Error('Missing WebMCP tool ' + name);
    const raw = await ctx.executeTool(tool, input);
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  }, ['bimbo_' + name, input]);
}

async function open(url, offline = false) {
  const page = await browser.newPage({ offline, locale: 'en-US', acceptDownloads: true });
  page.on('pageerror', (err) => errors.push(err.message));
  if (offline) await page.addInitScript(() => { delete window.showSaveFilePicker; });
  await page.goto(url);
  await page.waitForFunction(() => window.bimbo?.agent && window.bimbo.docId() === 'explore');
  await page.waitForFunction(async () => (await window.bimbo.agent.execute('bimbo_context')).ready);
  const ctx = await run(page, 'context');
  assert.equal(ctx.docId, docId);
  assert.equal(ctx.standalone, offline);
  assert.equal(ctx.writable, false);
  assert.equal(ctx.dirty, false);
  return page;
}

async function grant(page) {
  const agent = page.getByRole('button', { name: 'Agent access', exact: true });
  await agent.click();
  await page.getByRole('button', { name: 'Allow agent editing', exact: true }).click();
  await agent.click();
  assert.equal((await run(page, 'context')).writable, true);
}

function floor(n) {
  return { type: 'createStorey', id: 's:' + n, buildingId: 'b', name: 'Level ' + n, elevation: n * 3, height: 3 };
}

async function commit(page, baseRevision, intent) {
  const result = await run(page, 'commit', { docId, baseRevision, requestId: 'edit-' + baseRevision, intent, compact: true });
  assert.equal(result.revision, baseRevision + 1, JSON.stringify(result));
  assert.equal(result.counts.created, intent.items?.length ?? 1);
  assert.equal(result.diagnostics, undefined);
  await page.waitForFunction(async (revision) => {
    const ctx = await window.bimbo.agent.execute('bimbo_context');
    return ctx.ready && ctx.revision === revision;
  }, result.revision);
}

async function explore(page, input) {
  const reply = await run(page, 'explore', input);
  assert.equal(reply.isError, undefined, JSON.stringify(reply));
  assert.equal(reply.docId, docId);
  return reply.result;
}

async function checkPages(page, count) {
  const root = await explore(page);
  assert.equal(root.path, '/');
  assert.ok(root.items.some((row) => row.path === '/tree'));
  const site = (await explore(page, { path: '/tree' })).items[0];
  assert.equal(site.id, 'site:main');
  const building = (await explore(page, { path: site.path })).items[0];
  assert.equal(building.id, 'b');
  assert.equal((await explore(page, { path: building.path })).total, count);
  assert.equal((await explore(page, { path: '/types/Storey' })).total, count);
  assert.equal((await explore(page, { path: '/types/Storey', limit: 1 })).items[0].sample.height, 3);
  const keys = await explore(page, { path: '/schema/intent/createStorey/properties', fields: ['key'] });
  assert.ok(keys.items.some(row => row.key === 'elevation' && Object.keys(row).length === 1));
  const first = await explore(page, {
    path: '/entities', filter: { types: ['Storey'], nameContains: 'level' }, fields: ['id', 'elevation'], limit: 1,
  });
  assert.equal(first.total, count);
  assert.equal(first.items.length, 1);
  assert.deepEqual(first.items[0], { id: 's:0', elevation: 0 });
  assert.equal(first.next.docId, docId);
  assert.equal(first.next.baseRevision, (await run(page, 'context')).revision);
  const second = await explore(page, first.next);
  assert.equal(second.items.length, 1);
  assert.deepEqual(second.items[0], { id: 's:1', elevation: 3 });
  assert.deepEqual((await explore(page, { path: '/entities/' + second.items[0].id + '/name' })).items, ['Level 1']);
  assert.equal(second.next === null, count === 2);
  const high = await explore(page, {
    path: '/types/Storey', grep: 'ELEVATION', where: [{ field: 'elevation', op: '>', value: 0 }],
    fields: ['elevation'], limit: 1,
  });
  assert.deepEqual(high.items, [{ elevation: 3 }]);
  assert.equal((await explore(page, {
    path: '/types/Storey', where: [{ field: 'elevation', op: '>', value: 0 }], count: true,
  })).count, count - 1);
  assert.equal((await page.evaluate(() => window.bimbo.explore({ grep: 'Level', count: true }))).result.count, count);
  const preview = await run(page, 'plan', {
    docId, baseRevision: first.next.baseRevision, intent: floor(9), compact: true,
  });
  assert.deepEqual(preview.createdIds, ['s:9']);
  assert.equal(preview.diagnostics, undefined);
  assert.equal(preview.counts.created, 1);
  assert.deepEqual(await explore(page, {
    code: `return [bim.planOpen, (await bim.plan(${JSON.stringify(floor(9))})).createdIds]`,
  }), [(await run(page, 'context')).plan, ['s:9']]);
  const hits = await explore(page, { path: '/entities', grep: 'level', limit: 1 });
  assert.deepEqual(hits.items.map((row) => row.id), ['s:0']);
  assert.equal(hits.next.grep, 'level');
  assert.deepEqual((await explore(page, hits.next)).items.map((row) => row.id), ['s:1']);
  assert.ok((await explore(page, { path: '/guide/explore' })).items.length);
  assert.ok((await explore(page, { path: '/schema/intent/createWall' })).items.some((row) => row.key === 'properties'));
  assert.deepEqual(await explore(page, { code: 'return [typeof fetch, typeof document, typeof bim.commit]' }),
    ['undefined', 'undefined', 'undefined']);
  assert.equal(await explore(page, { code: 'return (await bim.get("s:1")).elevation' }), 3);
  assert.equal(await explore(page, { code: 'return (await bim.page("/types/Storey", {count:true})).count' }), count);
  assert.equal(await explore(page, {
    code: 'let n = 0; for await (const rows of bim.pages("Storey", {}, 1)) n += rows.length; return n',
  }), count);
  assert.equal((await run(page, 'explore', { code: 'return "x".repeat(20000)' })).isError, true);
  return first.next;
}

async function download(page, filename, action) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()]);
  assert.ok(file.suggestedFilename().endsWith('.bimbo.html'));
  const path = join(dir, filename);
  await file.saveAs(path);
  return pathToFileURL(path).href;
}

try {
  execFileSync(cli, [...db, 'init', '--name', 'Explore', '--id', docId]);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  server = spawn(cli, [...db, 'serve', '--port', String(port), '--viewer-dir', join(root, 'clients/viewer/dist')]);
  const deadline = Date.now() + 10000;
  while (!(await fetch(url + '/health').catch(() => null))?.ok) {
    assert.ok(server.exitCode === null && Date.now() < deadline, 'Server did not start');
    await sleep(50);
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    args: ['--enable-unsafe-swiftshader', '--enable-features=WebMCP'],
  });
  const web = await open(url + '/?doc=' + docId);
  const name = 'House </script> A';
  const seed = {
    type: 'batch', items: [{ type: 'createBuilding', id: 'b', name }, floor(0), floor(1)].map((intent) => ({ intent })),
  };
  assert.equal((await run(web, 'commit', { docId, baseRevision: 0, requestId: 'denied', intent: seed })).isError, true);
  await grant(web);
  await commit(web, 0, seed);
  const next = await checkPages(web, 2);
  await commit(web, 1, floor(2));
  const stale = await run(web, 'explore', next);
  assert.equal(stale.isError, true);
  assert.match(stale.error, /revision/i);

  await web.locator('.brand').click();
  const copy = await download(web, 'copy.bimbo.html', () => web.getByRole('menuitem', { name: /Save copy/ }).click());
  const local = await open(copy, true);
  assert.deepEqual((await explore(local, { path: '/entities/b/name' })).items, [name]);
  await checkPages(local, 3);
  await grant(local);
  await commit(local, 2, floor(3));
  assert.equal((await run(local, 'context')).dirty, true);
  const saved = await download(local, 'edited.bimbo.html', () => local.keyboard.press('Control+s'));
  assert.equal((await run(local, 'context')).dirty, false);
  await local.close();

  const reopened = await open(saved, true);
  assert.equal((await run(reopened, 'context')).revision, 3);
  assert.deepEqual((await explore(reopened, { path: '/entities/s:3/name' })).items, ['Level 3']);
  assert.equal((await run(web, 'context')).revision, 2);
  assert.equal((await explore(web, { path: '/types/Storey' })).total, 3);
  assert.deepEqual(errors, []);
  console.log('Explore passed: bounded reads, revision guard, read-only JS, offline copy, edit, save and reopen');
} finally {
  await browser?.close();
  if (server?.kill()) await once(server, 'exit');
  await rm(dir, { recursive: true, force: true });
}
