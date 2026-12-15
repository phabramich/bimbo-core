// End-to-end verification of a self-contained `.bimbo.html` file opened directly over `file://`
// in real Chrome with WebMCP enabled:
// 1. Zero-server startup, WASM boot, 3D render, multi-doc switching.
// 2. Built-in `bimbo_guide` documentation and executing its incremental from-scratch examples.
// 3. Incremental edits on an existing model + creating a brand new model from scratch via WebMCP.
// 4. Unsaved-changes guard (`beforeunload`) + self-saving to a new self-contained `.bimbo.html`.
// 5. Reopening the saved `.bimbo.html` in a fresh tab and importing it back via `bimbo import`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = process.env.BIMBO_CLI || join(root, 'target/release/bimbo');
const htmlPath = resolve(process.argv[2] || '/Users/phabramich/dev/bimbo-models/msj/MSJ/MSJ.bimbo.html');

const workDir = await mkdtemp(join(tmpdir(), 'bimbo-standalone-e2e-'));
let browser;

async function runTool(page, name, input = {}) {
  return page.evaluate(
    async ([toolName, payload]) => {
      const ctx = document.modelContext;
      if (ctx?.getTools && ctx?.executeTool) {
        const tool = (await ctx.getTools()).find((t) => t.name === toolName);
        if (tool) {
          const raw = await ctx.executeTool(tool, payload);
          return typeof raw === 'string' ? JSON.parse(raw) : raw;
        }
      }
      return window.bimbo.agent.execute(toolName, payload);
    },
    [name, input],
  );
}

try {
  browser = await chromium.launch({
    channel: process.env.BIMBO_BROWSER_CHANNEL || 'chrome',
    args: ['--enable-unsafe-swiftshader', '--enable-features=WebMCP'],
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 920 },
    locale: 'en-US',
    acceptDownloads: true,
  });

  const errors = [];
  const failedRequests = [];
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (!url.startsWith('blob:')) failedRequests.push(url + ' :: ' + (req.failure()?.errorText ?? 'failed'));
  });

  // 1. Open standalone .bimbo.html directly via file:// (zero server).
  const fileUrl = pathToFileURL(htmlPath).href;
  await page.goto(fileUrl);
  await page.waitForFunction(
    async () => {
      if (!window.bimbo?.agent) return false;
      const ctx = await window.bimbo.agent.execute('bimbo_context');
      return ctx.ready === true;
    },
    null,
    { timeout: 25000 },
  );

  // Verify standalone runtime status, initial doc, and WebGL canvas.
  const ctx0 = await runTool(page, 'bimbo_context');
  assert.equal(ctx0.standalone, true, 'expected standalone=true');
  assert.equal(ctx0.dirty, false, 'expected dirty=false on fresh open');
  assert.equal(ctx0.writable, false, 'agent must start read-only');
  assert.equal(ctx0.docId, 'msj', 'expected msj active by default');
  assert.ok(ctx0.docs.length >= 3, `expected >= 3 docs, got ${ctx0.docs.length}`);

  const canvasBox = await page.locator('.viewport-canvas-host canvas').boundingBox();
  assert.ok(canvasBox && canvasBox.width > 400 && canvasBox.height > 300, 'WebGL canvas did not mount');

  // 2. Verify bimbo_guide documentation and incremental workflow guidance.
  const guide = await runTool(page, 'bimbo_guide', { topic: 'all' });
  assert.ok(guide.overview?.coordinateSystem, 'guide missing overview');
  assert.ok(
    String(guide.workflow?.goldenRule || '').toLowerCase().includes('one giant transaction'),
    'guide missing incremental workflow rule',
  );
  assert.ok(guide.examples?.step1_catalog, 'guide missing examples');

  // Verify WebMCP tool descriptions mention incremental commits.
  const commitToolDesc = await page.evaluate(
    () => window.bimbo.agent.tools.find((t) => t.name === 'bimbo_commit')?.description ?? '',
  );
  assert.ok(
    commitToolDesc.toLowerCase().includes('do not have to build or change the whole model in one transaction'),
    'bimbo_commit description should explain incremental commits',
  );

  // Verify list_docs and switch_doc work offline.
  const listed = await runTool(page, 'bimbo_list_docs');
  assert.deepEqual(
    listed.docs.map((d) => d.id).sort(),
    ['layers', 'msj', 'survey'],
  );
  await runTool(page, 'bimbo_switch_doc', { docId: 'layers' });
  await page.waitForFunction(async () => (await window.bimbo.agent.execute('bimbo_context')).docId === 'layers');
  await runTool(page, 'bimbo_switch_doc', { docId: 'msj' });
  await page.waitForFunction(async () => (await window.bimbo.agent.execute('bimbo_context')).docId === 'msj');

  // Verify beforeunload does NOT trigger before edits.
  const preventedBeforeEdit = await page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  assert.equal(preventedBeforeEdit, false, 'beforeunload should not block when clean');

  // 3. Enable WebMCP agent editing.
  await page.getByRole('button', { name: 'Agent access', exact: true }).click();
  await page.getByRole('button', { name: 'Allow agent editing', exact: true }).click();

  // 4. Incremental edit on existing `msj` document (discover actual root Site ID via bimbo_query).
  const siteQuery = await runTool(page, 'bimbo_query', { filter: { types: ['Site'] } });
  assert.equal(siteQuery.items.length, 1, 'expected single root Site');
  const msjSiteId = siteQuery.items[0].id;
  const msjEdit = await runTool(page, 'bimbo_commit', {
    docId: 'msj',
    baseRevision: 0,
    requestId: 'e2e-msj-1',
    intent: {
      type: 'createMass',
      id: 'mass:e2e-pavilion',
      parentId: msjSiteId,
      name: 'E2E Info Pavilion',
      usage: 'commercial',
      form: {
        mode: 'extruded',
        base: {
          kind: 'polygon',
          outer: [
            [0, 0],
            [6, 0],
            [6, 4],
            [0, 4],
          ],
        },
        baseOffset: 0,
        height: 3.5,
      },
    },
  });
  assert.equal(msjEdit.isError, undefined, JSON.stringify(msjEdit));
  assert.equal(msjEdit.revision, 1);

  // Verify dirty flag, title indicator, save button highlight, and beforeunload guard!
  const ctxDirty = await runTool(page, 'bimbo_context');
  assert.equal(ctxDirty.dirty, true, 'expected dirty=true after edit');
  assert.ok((await page.title()).startsWith('● '), `expected dirty title indicator, got: ${await page.title()}`);
  assert.ok(
    await page.locator('.save-html.dirty').isVisible(),
    'expected visible highlighted Save button when dirty',
  );
  const preventedAfterEdit = await page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  assert.equal(preventedAfterEdit, true, 'beforeunload MUST prevent closing when dirty');

  // 5. Create a brand new document from scratch via WebMCP and run ALL incremental examples from bimbo_guide!
  const createdDoc = await runTool(page, 'bimbo_create_doc', guide.examples.step0_createDoc.input);
  assert.equal(createdDoc.isError, undefined, JSON.stringify(createdDoc));
  assert.equal(createdDoc.docId, 'house-demo');
  assert.equal(createdDoc.revision, 0);

  await page.waitForFunction(
    async () => {
      const c = await window.bimbo.agent.execute('bimbo_context');
      return c.docId === 'house-demo' && c.ready === true && c.writable === true;
    },
    null,
    { timeout: 15000 },
  );

  // Step 1: catalog
  const s1 = await runTool(page, 'bimbo_commit', guide.examples.step1_catalog.input);
  assert.equal(s1.isError, undefined, JSON.stringify(s1));
  assert.equal(s1.revision, 1);

  // Step 2: building + storey
  const s2 = await runTool(page, 'bimbo_commit', guide.examples.step2_buildingAndStorey.input);
  assert.equal(s2.isError, undefined, JSON.stringify(s2));
  assert.equal(s2.revision, 2);

  // Step 3: slab + wall chain
  const s3 = await runTool(page, 'bimbo_commit', guide.examples.step3_wallsAndSlab.input);
  assert.equal(s3.isError, undefined, JSON.stringify(s3));
  assert.equal(s3.revision, 3);
  const southWallId = s3.createdIds.find((id) => id.startsWith('wall:'));
  assert.ok(southWallId, `expected a created wall ID in ${JSON.stringify(s3.createdIds)}`);

  // Step 4: space + door opening (plug in actual wallId from step 3)
  const step4Input = structuredClone(guide.examples.step4_spaceAndOpening.input);
  step4Input.intent.items[1].intent.wallId = southWallId;
  const s4 = await runTool(page, 'bimbo_commit', step4Input);
  assert.equal(s4.isError, undefined, JSON.stringify(s4));
  assert.equal(s4.revision, 4);

  // Step 5: conceptual mass
  const s5 = await runTool(page, 'bimbo_commit', guide.examples.conceptualMassExample.input);
  assert.equal(s5.isError, undefined, JSON.stringify(s5));
  assert.equal(s5.revision, 5);

  // Step 6: pushPullEntity edit
  const s6 = await runTool(page, 'bimbo_commit', guide.examples.editExistingExample.input);
  assert.equal(s6.isError, undefined, JSON.stringify(s6));
  assert.equal(s6.revision, 6);

  // Verify all 5 reports work locally in WASM!
  for (const report of ['checks', 'clashes', 'coordination', 'quantities', 'norms']) {
    const res = await runTool(page, 'bimbo_report', { report });
    assert.equal(res.isError, undefined, `report ${report} failed: ${JSON.stringify(res)}`);
  }

  // Verify 2D SVG floor plan works offline too!
  const svgLen = await page.evaluate(async () => {
    const resp = await fetch('/api/v1/docs/house-demo/storeys/storey%3A1/svg?width=800&height=600');
    if (!resp.ok) throw new Error('svg status ' + resp.status);
    return (await resp.text()).length;
  });
  assert.ok(svgLen > 200, 'expected non-empty SVG floor plan');

  // 6. Save updated self-contained HTML via the Save button (force fallback download in headless Chrome).
  await page.evaluate(() => {
    delete window.showSaveFilePicker;
  });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.save-html').click(),
  ]);
  const savedHtmlPath = join(workDir, 'reopened.bimbo.html');
  await download.saveAs(savedHtmlPath);

  // Verify dirty cleared after save and beforeunload is clear again!
  const ctxClean = await runTool(page, 'bimbo_context');
  assert.equal(ctxClean.dirty, false, 'expected dirty=false after saving');
  assert.ok(!(await page.title()).startsWith('● '), 'dirty indicator should clear after saving');
  const preventedAfterSave = await page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  assert.equal(preventedAfterSave, false, 'beforeunload should not block after saving');

  // Verify saved HTML is genuinely self-contained and has balanced script tags.
  const savedHtmlText = await readFile(savedHtmlPath, 'utf8');
  assert.ok(savedHtmlText.startsWith('<!doctype html>'), 'saved HTML must start with <!doctype html>');
  assert.equal((savedHtmlText.match(/<\/script>/gi) ?? []).length, 3, 'expected 3 </script> tags in saved HTML');
  assert.ok(savedHtmlText.includes('mass:e2e-pavilion'), 'saved HTML missing msj edit');
  assert.ok(savedHtmlText.includes('house-demo'), 'saved HTML missing created document');

  // 7. Open the SAVED self-contained HTML in a brand new tab over file://!
  const page2 = await context.newPage();
  page2.setDefaultTimeout(20000);
  page2.on('pageerror', (err) => errors.push('reopened: ' + err.message));
  await page2.goto(pathToFileURL(savedHtmlPath).href);
  await page2.waitForFunction(
    async () => {
      if (!window.bimbo?.agent) return false;
      const c = await window.bimbo.agent.execute('bimbo_context');
      return c.ready === true;
    },
    null,
    { timeout: 25000 },
  );

  const reopenedCtx = await runTool(page2, 'bimbo_context');
  assert.equal(reopenedCtx.docId, 'house-demo', 'reopened HTML should restore activeDocId');
  assert.equal(reopenedCtx.revision, 6, 'reopened house-demo should be at revision 6');
  assert.equal(reopenedCtx.dirty, false, 'reopened HTML should start clean');
  const reopenedDocs = await runTool(page2, 'bimbo_list_docs');
  assert.deepEqual(
    reopenedDocs.docs.map((d) => [d.id, d.revision]).sort(),
    [
      ['house-demo', 6],
      ['layers', 0],
      ['msj', 1],
      ['survey', 0],
    ],
  );

  // Verify the saved mass in house-demo has the updated height (2.8 + 0.6 = 3.4).
  const inspectedMass = await runTool(page2, 'bimbo_inspect', { id: 'mass:annex' });
  assert.ok(
    Math.abs(inspectedMass.entity.form.height - 3.4) < 1e-6,
    `expected height 3.4, got ${inspectedMass.entity.form.height}`,
  );

  // 8. Verify lossless CLI roundtrip: `bimbo import reopened.bimbo.html --all` into a fresh SQLite DB!
  const reimportDb = join(workDir, 'reimported.db');
  const importedJson = execFileSync(cli, ['--db', reimportDb, 'import', savedHtmlPath, '--all'], {
    encoding: 'utf8',
  });
  const importedDocs = JSON.parse(importedJson);
  assert.equal(importedDocs.length, 4, `expected 4 imported docs, got ${importedDocs.length}`);
  const listedDb = JSON.parse(execFileSync(cli, ['--db', reimportDb, 'list'], { encoding: 'utf8' }));
  assert.deepEqual(
    listedDb.map((d) => [d.id, d.revision]).sort(),
    [
      ['house-demo', 6],
      ['layers', 0],
      ['msj', 1],
      ['survey', 0],
    ],
  );

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  assert.deepEqual(failedRequests, [], `unexpected failed requests: ${failedRequests.join('; ')}`);

  console.log(
    JSON.stringify(
      {
        ok: true,
        sourceHtml: htmlPath,
        savedHtmlBytes: savedHtmlText.length,
        reopenedDocs: reopenedDocs.docs.map((d) => ({
          id: d.id,
          revision: d.revision,
          entityCount: d.entityCount,
        })),
        webmcpToolCount: await page2.evaluate(() => window.bimbo.agent.tools.length),
      },
      null,
      2,
    ),
  );
} finally {
  if (browser) await browser.close();
  await rm(workDir, { recursive: true, force: true });
}
