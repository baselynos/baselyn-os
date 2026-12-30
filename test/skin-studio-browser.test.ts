import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findChrome, launch } from './cdp.ts';
import { side } from './messages-kit.ts';
import { TOKEN, stop } from './helpers.ts';

const found = findChrome();
test(
  'the owner can create, preview, save, duplicate, undo, restore and switch devices',
  { skip: 'bin' in found ? false : found.why },
  async (t) => {
    if (!('bin' in found)) return;
    const root = join(import.meta.dirname, '..'),
      dist = mkdtempSync(join(tmpdir(), 'studio-test-'));
    t.after(() => rmSync(dist, { recursive: true, force: true }));
    const { build } = await import('vite');
    await build({
      root,
      configFile: join(root, 'vite.config.ts'),
      logLevel: 'error',
      build: { outDir: dist, emptyOutDir: true, copyPublicDir: false },
    });
    cpSync(join(root, 'public', 'icons'), join(dist, 'icons'), { recursive: true });
    const host = await side('Test', { BWOS_DIST: dist });
    t.after(async () => {
      await stop(host.srv);
      rmSync(host.box.dir, { recursive: true, force: true });
    });
    const chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : []);
    t.after(() => chrome.close());
    for (const width of [1366, 820, 390]) {
      const page = await chrome.newPage({ width, height: 850 }, { mobile: width === 390 });
      await page.cookie({ name: 'bwos', value: TOKEN, url: host.box.base });
      const button = (name: string) =>
        `[...document.querySelectorAll((document.querySelector('.bs[open]')?'.bs ':'')+'button')].find(b=>b.offsetWidth&&[b.innerText.trim(),b.getAttribute('aria-label')].includes(${JSON.stringify(name)}))`;
      async function click(name: string) {
        const target = button(name);
        await page.waitFor(target, name);
        await page.eval(`(${target}).click()`);
        await page.settle();
      }
      await page.goto(host.box.base + '/?view=settings');
      await click('Open Skin Studio');
      await click('Advanced');
      await click('Simple');
      await page.eval("document.querySelectorAll('.bs-examples button')[1].click()");
      await page.settle();
      await click('Undo');
      await click('Redo');
      await click('Light');
      await click(width === 390 ? 'Phone' : width === 820 ? 'Tablet' : 'Desktop');
      assert.equal(await page.eval("document.querySelector('.bs-device .bs-name').textContent"), 'Kiln');
      assert.ok(await page.eval("document.querySelector('.bs-holder').getBoundingClientRect().height>120"));
      assert.ok(await page.eval("document.querySelector('.bs-screen').getBoundingClientRect().width>120"));
      const fill = async (label: string, value: string) => {
        await page.eval(`(() => {
          const input = document.querySelector('.bs input[aria-label=' + JSON.stringify(${JSON.stringify(label)}) + ']');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input,${JSON.stringify(value)});
          input.dispatchEvent(new Event('input',{bubbles:true}));
        })()`);
        await page.settle();
      };
      const heading = () => page.eval("document.querySelector('.bs-device .bs-name').textContent");
      await fill('Skin name', 'Home');
      assert.equal(await heading(), 'Home');
      await click('Manage and share');
      await click('Reset edits');
      assert.equal(await heading(), 'Kiln');
      if (width === 1366) {
        // Delay only this request. A pending helper must never erase a newer manual edit.
        await page.eval(`(() => {
          const original = window.fetch;
          window.fetch = (url,...args) => String(url).endsWith('/catalog/studio/design')
            ? new Promise((resolve)=>{window.finishDesign=()=>{window.fetch=original;resolve(new Response('{}',{status:409}));};})
            : original(url,...args);
        })()`);
        await fill('Describe a look', 'Blue sky');
        await click('Try with AI');
        await page.waitFor('!!window.finishDesign', 'request started');
        await fill('Skin name', 'My latest change');
        await page.eval('window.finishDesign()');
        await page.waitFor("document.body.innerText.includes('Kept your latest edits')", 'kept newer edits');
        assert.equal(await heading(), 'My latest change');
        await click('Undo');
        assert.equal(await heading(), 'Kiln');
      }
      if (width === 390) {
        await click('Advanced');
        for (const [w, h] of [
          [320, 568],
          [568, 320],
          [844, 390],
          [820, 1180],
        ]) {
          await page.resize({ width: w, height: h });
          for (const device of ['Phone', 'Tablet', 'Desktop']) {
            await click(device);
            assert.ok(
              await page.eval(`(() => {
              const rect = s => document.querySelector(s).getBoundingClientRect();
              const tools = document.querySelector('.bs-tools');
              const stage = rect('.bs-stage'), preview = rect('.bs-device');
              return tools.scrollWidth <= tools.clientWidth + 2 &&
                preview.height >= 100 && preview.top >= stage.top - 1 && preview.bottom <= stage.bottom + 1 &&
                rect('.bs-apply').right <= innerWidth + 1;
            })()`),
              device + ' at ' + w + ' × ' + h,
            );
          }
        }
        await page.resize({ width, height: 850 });
        await click('Simple');
      }
      await click('Save & apply');
      await page.waitFor("document.documentElement.hasAttribute('data-studio')", 'applied');
      await click('Manage and share');
      await click('Duplicate');
      await click('Save');
      assert.equal(
        await page.eval("document.querySelectorAll('.bs-tools button.bs-row').length"),
        2,
      );
      await click('Manage and share');
      await click('Restore previous');
      await page.waitFor("!document.documentElement.hasAttribute('data-studio')", 'OS style restored');
      await click('Close');
      await page.eval("localStorage.removeItem('baselyn.studio.v1')");
      await page.close();
    }
  },
);
