import { ui, apiUrl, esc, fmtTokens } from './state.js';
import { tr } from './i18n.js';

let lastScan = null;
let initialized = false;

function categoryLabel(cat) {
  const map = {
    lockfile: 'aiIgnCatLock',
    minified: 'aiIgnCatMin',
    vector_asset: 'aiIgnCatSvg',
    data_dump: 'aiIgnCatDump',
    generated: 'aiIgnCatGen',
    large_source: 'aiIgnCatSrc',
    large_text: 'aiIgnCatText',
  };
  return tr(map[cat] || 'aiIgnCatText');
}

function getSelectedPlatformIds() {
  const boxes = document.querySelectorAll('#ai-ignore-platforms input[type="checkbox"]:checked');
  return Array.from(boxes).map((b) => b.value).filter(Boolean);
}

function getSelectedFilePatterns() {
  const boxes = document.querySelectorAll('#ai-ignore-files input[type="checkbox"]:checked');
  return Array.from(boxes).map((b) => b.value).filter(Boolean);
}

function updateApplyBtnState() {
  const btn = document.getElementById('btn-ai-ignore-apply');
  if (!btn) return;
  const files = getSelectedFilePatterns();
  const platforms = getSelectedPlatformIds();
  btn.disabled = files.length === 0 || platforms.length === 0;
  btn.textContent = files.length > 0
    ? tr('aiIgnApplyCount', files.length, platforms.length)
    : tr('aiIgnApplyBtn');
}

export function renderAiIgnoreScan() {
  const rootInput = document.getElementById('ai-ignore-root');
  const platWrap = document.getElementById('ai-ignore-platforms');
  const filesWrap = document.getElementById('ai-ignore-files');
  const summaryEl = document.getElementById('ai-ignore-summary');
  if (!platWrap || !filesWrap || !summaryEl) return;

  const data = lastScan;
  if (!data) {
    summaryEl.textContent = tr('aiIgnIdle');
    filesWrap.innerHTML = '';
    platWrap.innerHTML = '';
    updateApplyBtnState();
    return;
  }

  if (rootInput && data.projectRoot && !rootInput.value.trim()) {
    rootInput.value = data.projectRoot;
  }

  const platforms = Array.isArray(data.platforms) ? data.platforms : [];
  platWrap.innerHTML = platforms.map((p) => {
    const checked = p.defaultSelected ? 'checked' : '';
    const badge = p.detected ? `<span class="ai-ign-det" title="${esc(p.relPath)}">${esc(tr('aiIgnDetected'))}</span>` : '';
    return `<label class="ai-ign-chip" title="${esc(p.relPath)}">` +
      `<input type="checkbox" value="${esc(p.id)}" ${checked} />` +
      `<span>${esc(p.label)}</span>${badge}</label>`;
  }).join('');

  if (data.needsPath) {
    summaryEl.textContent = tr('aiIgnNeedsPath');
    filesWrap.innerHTML = '';
    updateApplyBtnState();
    return;
  }

  if (!data.ok) {
    summaryEl.textContent = tr('aiIgnScanErr', data.error || 'error');
    filesWrap.innerHTML = '';
    updateApplyBtnState();
    return;
  }

  const files = Array.isArray(data.files) ? data.files : [];
  if (files.length === 0) {
    summaryEl.textContent = tr('aiIgnClean', data.scannedFiles || 0);
    filesWrap.innerHTML = '';
    updateApplyBtnState();
    return;
  }

  const selectedPlatIds = new Set(getSelectedPlatformIds());
  summaryEl.textContent = tr(
    'aiIgnFoundSummary',
    files.length,
    Math.round(data.totalSizeKb || 0),
    fmtTokens(data.totalEstTokens || 0),
  );

  filesWrap.innerHTML = files.map((f) => {
    const ignoredSet = new Set(f.ignoredIn || []);
    const allSelectedCovered = selectedPlatIds.size > 0 && Array.from(selectedPlatIds).every((id) => ignoredSet.has(id));
    const checked = f.recommended && !allSelectedCovered ? 'checked' : '';
    const statusBadge = allSelectedCovered
      ? `<span class="ai-ign-ok" title="${esc(tr('aiIgnCoveredTip'))}">✓</span>`
      : '';
    return `<label class="ai-ign-row" title="${esc(f.relPath)}">` +
      `<input type="checkbox" value="${esc(f.relPath)}" ${checked} />` +
      `<span class="ai-ign-path">${esc(f.relPath)}</span>` +
      `<span class="ai-ign-cat">${esc(categoryLabel(f.category))}</span>` +
      `<span class="ai-ign-meta">${Math.round(f.sizeKb)} KB · ~${esc(fmtTokens(f.estTokens))}</span>` +
      statusBadge +
      `</label>`;
  }).join('');

  updateApplyBtnState();
}

export async function loadAiIgnoreScan(explicitPath = '') {
  const rootInput = document.getElementById('ai-ignore-root');
  const statusEl = document.getElementById('ai-ignore-status');
  const scanBtn = document.getElementById('btn-ai-ignore-scan');
  const targetPath = (explicitPath || rootInput?.value || '').trim();

  if (scanBtn) scanBtn.disabled = true;
  if (statusEl) statusEl.textContent = tr('aiIgnScanning');
  try {
    const extra = { convId: ui.selectedConv || 'auto' };
    if (targetPath) extra.path = targetPath;
    const res = await fetch(apiUrl('/api/ai-ignore/scan', extra));
    lastScan = await res.json();
    if (rootInput && lastScan.projectRoot) rootInput.value = lastScan.projectRoot;
    renderAiIgnoreScan();
    if (statusEl) statusEl.textContent = '';
  } catch {
    if (statusEl) statusEl.textContent = tr('aiIgnScanErr', 'network');
  } finally {
    if (scanBtn) scanBtn.disabled = false;
  }
}

async function applySelectedIgnores() {
  const rootInput = document.getElementById('ai-ignore-root');
  const statusEl = document.getElementById('ai-ignore-status');
  const applyBtn = document.getElementById('btn-ai-ignore-apply');
  const projectRoot = (rootInput?.value || lastScan?.projectRoot || '').trim();
  const patterns = getSelectedFilePatterns();
  const platformIds = getSelectedPlatformIds();

  if (!projectRoot || patterns.length === 0 || platformIds.length === 0) return;
  if (applyBtn) applyBtn.disabled = true;
  if (statusEl) statusEl.textContent = tr('aiIgnApplying');

  try {
    const res = await fetch(apiUrl('/api/ai-ignore/apply'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectRoot, patterns, platformIds, createBackup: true }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      if (statusEl) statusEl.textContent = tr('aiIgnApplyErr', data.error || 'error');
      return;
    }
    const parts = (data.results || []).map((r) => {
      if (r.status === 'error') return `${r.relPath || r.platformId}: ⚠`;
      if (r.status === 'unchanged') return `${r.relPath} (=)`;
      return `${r.relPath} (+${r.addedCount})`;
    });
    if (statusEl) statusEl.textContent = `${tr('aiIgnDone')} ${parts.join(', ')}`;
    await loadAiIgnoreScan(projectRoot);
    if (statusEl) statusEl.textContent = `${tr('aiIgnDone')} ${parts.join(', ')}`;
  } catch {
    if (statusEl) statusEl.textContent = tr('aiIgnApplyErr', 'network');
  } finally {
    updateApplyBtnState();
  }
}

export function initAiIgnorePanel() {
  if (initialized) return;
  initialized = true;

  const scanBtn = document.getElementById('btn-ai-ignore-scan');
  const applyBtn = document.getElementById('btn-ai-ignore-apply');
  const rootInput = document.getElementById('ai-ignore-root');
  const platWrap = document.getElementById('ai-ignore-platforms');
  const filesWrap = document.getElementById('ai-ignore-files');

  if (scanBtn) scanBtn.addEventListener('click', () => loadAiIgnoreScan());
  if (applyBtn) applyBtn.addEventListener('click', applySelectedIgnores);
  if (rootInput) {
    rootInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadAiIgnoreScan();
      }
    });
  }
  if (platWrap) platWrap.addEventListener('change', updateApplyBtnState);
  if (filesWrap) filesWrap.addEventListener('change', updateApplyBtnState);
}
