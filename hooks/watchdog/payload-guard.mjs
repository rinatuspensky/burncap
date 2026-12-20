import fs from 'node:fs';
import path from 'node:path';
import { resolveGuardMode } from '../../core/guard-modes.mjs';

const PDF_DOC_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|tiff?|heic)$/i;
const TEXT_EXT_RE = /\.(txt|log|json|jsonl|csv|tsv|md|xml|ya?ml|sql|html?|css|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|cs|cpp|c|h|sh|ps1|bat|ini|cfg|conf|env|toml)$/i;

/**
 * Formats a token count as K or M.
 * @param {number} n
 * @returns {string}
 */
export function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${Math.round(n / 1_000)}K`;
}

/**
 * Formats byte size in Russian KB / MB units.
 * @param {number} bytes
 * @returns {string}
 */
export function fmtBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

/**
 * Extracts attached file paths from ADDITIONAL_METADATA or .user_uploaded/ references.
 * @param {string} rawLastInput
 * @returns {string[]}
 */
export function extractAttachedFilePaths(rawLastInput) {
  const found = new Set();
  if (!rawLastInput) return [];

  const metaMatch = rawLastInput.match(/<ADDITIONAL_METADATA>([\s\S]*?)<\/ADDITIONAL_METADATA>/i);
  const metaText = metaMatch ? metaMatch[1] : '';

  for (const line of metaText.split(/\r?\n/)) {
    const bullet = line.match(/^\s*-\s+((?:[A-Za-z]:[\\/]|\/)[^\r\n]+?)\s*$/);
    if (bullet) {
      const candidate = bullet[1].replace(/^["']|["']$/g, '').trim();
      if (candidate) found.add(candidate);
    }
  }

  // Fallback: catch any .user_uploaded/ path anywhere in lastUserInput
  const uploadMatches = rawLastInput.matchAll(/(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|]+?[\\/]\.user_uploaded[\\/][^\s"'<>|]+/gi);
  for (const m of uploadMatches) {
    found.add(m[0]);
  }

  return [...found];
}

/**
 * Checks whether the user's message or attached files exceed safe payload thresholds.
 * @param {string} rawLastInput
 * @param {string} userText
 * @param {object} settings
 * @returns {string|null}
 */
export function checkLargeUserPayload(rawLastInput, userText, settings) {
  if (resolveGuardMode(settings, 'fileGuard') === 'off') return null;

  const maxTextBytes = Math.round((settings.maxTextKb || 40) * 1024);
  const maxPdfBytes = Math.round((settings.maxPdfMb || 2) * 1024 * 1024);
  const maxMediaBytes = Math.round((settings.maxMediaMb || 5) * 1024 * 1024);
  const maxImageCount = Math.round(settings.maxImageCount || 4);

  const reasons = [];

  const textBytes = Buffer.byteLength(userText || '', 'utf8');
  if (textBytes > maxTextBytes) {
    reasons.push(`текст ${fmtBytes(textBytes)}`);
  }

  const paths = extractAttachedFilePaths(rawLastInput);
  let totalBytes = 0;
  let imageCount = 0;
  let fileCount = 0;
  let hasIndividualSizeReason = false;

  for (const fp of paths) {
    try {
      if (!fs.existsSync(fp)) continue;
      const stat = fs.statSync(fp);
      if (!stat.isFile()) continue;
      fileCount += 1;
      totalBytes += stat.size;
      const base = path.basename(fp);
      if (IMAGE_EXT_RE.test(base)) imageCount += 1;

      if (TEXT_EXT_RE.test(base) && stat.size > maxTextBytes) {
        reasons.push(`${base}, ${fmtBytes(stat.size)}`);
        hasIndividualSizeReason = true;
      } else if (PDF_DOC_EXT_RE.test(base) && stat.size > maxPdfBytes) {
        reasons.push(`${base}, ${fmtBytes(stat.size)}`);
        hasIndividualSizeReason = true;
      } else if (stat.size > maxMediaBytes) {
        reasons.push(`${base}, ${fmtBytes(stat.size)}`);
        hasIndividualSizeReason = true;
      }
    } catch {
      // Ignore unreadable paths
    }
  }

  if (imageCount > maxImageCount) {
    reasons.push(`${imageCount} картинок`);
  }

  if (fileCount > 1 && totalBytes > maxMediaBytes && !hasIndividualSizeReason) {
    reasons.push(`${fileCount} файла, ${fmtBytes(totalBytes)}`);
  }

  if (reasons.length === 0) return null;

  const what = reasons.length === 1 ? reasons[0] : `${reasons.length} тяжёлых вложения`;
  return `⛔ Слишком тяжёлое вложение (${what}) — раздует чат и сделает шаги дороже. Передай путь к файлу вместо вложения или напиши «продолжай», чтобы отправить целиком.`;
}
