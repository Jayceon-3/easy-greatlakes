import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { reviewSetup, previewHtml } = require('../vscode-extension/setup-preview.cjs');

function fixture() {
  const calls = [];
  let message, close;
  let closed = false;
  const panel = {
    visible: true,
    webview: { html: '', onDidReceiveMessage: callback => { message = callback; return { dispose() {} }; } },
    onDidDispose: callback => { close = callback; return { dispose() {} }; },
    dispose: () => { if (closed) return; closed = true; close?.(); },
  };
  const vscode = { ViewColumn: { Active: -1 }, window: {
    createWebviewPanel: (...args) => { calls.push(args); return panel; },
    showWarningMessage: () => assert.fail('preview must not depend on a transient notification or modal dialog'),
  } };
  return { vscode, calls, panel, send: value => message(value) };
}

test('preview remains pending when focus changes and resolves only after explicit Apply', async () => {
  const f = fixture();
  let settled = false;
  const pending = reviewSetup(f.vscode, 'Config preview').then(result => { settled = true; return result; });
  assert.equal(f.calls[0][3].retainContextWhenHidden, true);
  f.panel.visible = false;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  assert.ok(f.panel.webview.html.includes('Apply and Test Login'));
  f.panel.visible = true;
  f.send({ action: 'unknown' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  f.send({ action: 'apply' });
  assert.equal(await pending, true);
  f.send({ action: 'cancel' });
  assert.equal(settled, true);
});

test('Cancel, closing the preview, and Stop Waiting all reject approval', async () => {
  for (const action of ['cancel', 'close', 'abort']) {
    const f = fixture(), controller = new AbortController();
    const pending = reviewSetup(f.vscode, 'Config preview', { signal: controller.signal });
    if (action === 'cancel') f.send({ action: 'cancel' });
    if (action === 'close') f.panel.dispose();
    if (action === 'abort') controller.abort();
    assert.equal(await pending, false);
    f.send({ action: 'apply' });
    assert.equal(await pending, false);
  }
});

test('an already cancelled request does not open a preview', async () => {
  const f = fixture(), controller = new AbortController(); controller.abort();
  assert.equal(await reviewSetup(f.vscode, 'Config preview', { signal: controller.signal }), false);
  assert.equal(f.calls.length, 0);
});

test('SSH config is escaped as text and preview scripts require a nonce', () => {
  const content = '</pre><script>vscode.postMessage({action:"apply"})</script>';
  const html = previewHtml(content, 'testnonce');
  assert.ok(!html.includes(content));
  assert.ok(html.includes('&lt;/pre&gt;&lt;script&gt;'));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes("script-src 'nonce-testnonce'"));
});
