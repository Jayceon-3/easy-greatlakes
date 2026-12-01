const { randomUUID } = require('node:crypto');

function escapeHtml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
function previewHtml(content, nonce) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
html, body { height: 100%; margin: 0; }
body { display: grid; grid-template-rows: auto minmax(0, 1fr); color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); }
header { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--vscode-panel-border); }
header span { flex: 1; }
button { cursor: pointer; border: 1px solid transparent; border-radius: 2px; padding: 7px 12px; font-family: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button:hover { background: var(--vscode-button-hoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button:disabled { cursor: default; opacity: .6; }
pre { min-height: 0; overflow: auto; margin: 0; padding: 16px; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); line-height: 1.5; }
</style></head><body>
<header><span id="status">Review the changes below.</span><button id="apply">Apply and Test Login</button><button id="cancel" class="secondary">Cancel</button></header>
<pre tabindex="0" aria-label="Connection setup changes">${escapeHtml(content)}</pre>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
let submitted = false;
for (const action of ['apply', 'cancel']) {
  document.getElementById(action).addEventListener('click', () => {
    if (submitted) return;
    submitted = true;
    document.getElementById('apply').disabled = true;
    document.getElementById('cancel').disabled = true;
    document.getElementById('status').textContent = action === 'apply' ? 'Applying setup…' : 'Cancelling…';
    vscode.postMessage({ action });
  });
}
</script></body></html>`;
}

function reviewSetup(vscode, content, { signal } = {}) {
  if (signal?.aborted) return Promise.resolve(false);
  const panel = vscode.window.createWebviewPanel('greatLakes.setupPreview', 'Great Lakes — Review setup', vscode.ViewColumn.Active, {
    enableScripts: true, retainContextWhenHidden: true,
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const subscriptions = [];
    function finish(approved, error) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', aborted);
      for (const subscription of subscriptions) subscription.dispose();
      panel.dispose();
      if (error) reject(error); else resolve(approved);
    }
    const aborted = () => finish(false);
    try {
      subscriptions.push(panel.onDidDispose(() => finish(false)));
      subscriptions.push(panel.webview.onDidReceiveMessage(message => {
        if (message?.action === 'apply') finish(true);
        else if (message?.action === 'cancel') finish(false);
      }));
      signal?.addEventListener('abort', aborted, { once: true });
      if (signal?.aborted) { finish(false); return; }
      panel.webview.html = previewHtml(content, randomUUID().replaceAll('-', ''));
    } catch (error) { finish(false, error); }
  });
}
module.exports = { reviewSetup, previewHtml };
