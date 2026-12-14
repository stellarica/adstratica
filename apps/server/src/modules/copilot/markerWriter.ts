import path from 'node:path';
import type { VaultNoteDto } from '@adstratica/shared';
import type { VaultService } from '../../vault/syncService.js';

export function buildMarkerPair(markerName: string): { startMarker: string; endMarker: string } {
  const cleanMarker = markerName.replace(/[^A-Z0-9_]/gi, '_').toUpperCase();
  return {
    startMarker: `<!-- ADSTRATICA:${cleanMarker}:START -->`,
    endMarker: `<!-- ADSTRATICA:${cleanMarker}:END -->`,
  };
}

/**
 * Safely injects or updates a marker-bounded section inside a vault Markdown file.
 * Handles:
 *  (a) Missing markers -> appends bounded START/END block cleanly
 *  (b) Existing valid START..END -> replaces ONLY inside markers, preserving external prose byte-for-byte
 *  (c) Corrupt/orphan START without END (or END before START) -> repairs cleanly while preserving user prose before START
 */
export async function writeCopilotMarkerSection(
  vaultService: VaultService,
  relPathInput: string,
  markerName: string,
  newContent: string,
): Promise<VaultNoteDto> {
  const relPath = relPathInput.trim();
  const existing = vaultService.getNote(relPath);
  const currentRaw =
    existing?.rawMarkdown ?? `# ${path.posix.basename(relPath, '.md')}\n`;

  const normalized = currentRaw.replace(/\r\n/g, '\n');
  const { startMarker, endMarker } = buildMarkerPair(markerName);
  const startIdx = normalized.indexOf(startMarker);
  const endIdx = normalized.indexOf(endMarker);

  // Normal case: valid START..END pair -> delegate directly to vaultService.upsertMarkerSection
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    return vaultService.upsertMarkerSection(relPath, markerName, newContent);
  }

  // Missing both markers -> delegate directly to vaultService.upsertMarkerSection
  if (startIdx === -1 && endIdx === -1) {
    return vaultService.upsertMarkerSection(relPath, markerName, newContent);
  }

  // Corrupt marker repair: orphan START without valid END (or stray END before START)
  const block = `${startMarker}\n${newContent.trimEnd()}\n${endMarker}`;
  let repaired: string;
  if (startIdx !== -1) {
    const rawBefore = normalized.slice(0, startIdx);
    const before =
      endIdx !== -1 && endIdx < startIdx
        ? rawBefore.replaceAll(`${endMarker}\n`, '').replaceAll(endMarker, '')
        : rawBefore;
    const afterStart = normalized.slice(startIdx + startMarker.length);
    // Preserve any subsequent ADSTRATICA marker block (e.g. COPILOT_RECAP) if present
    const nextMarkerMatch = /<!--\s*ADSTRATICA:[A-Z0-9_]+:(?:START|END)\s*-->/.exec(afterStart);
    if (nextMarkerMatch && nextMarkerMatch.index !== undefined) {
      let tail = afterStart.slice(nextMarkerMatch.index);
      if (nextMarkerMatch[0].replace(/\s+/g, ' ') === endMarker) {
        tail = tail.slice(nextMarkerMatch[0].length).replace(/^\n+/, '');
      }
      repaired = tail ? `${before}${block}\n\n${tail}` : `${before}${block}\n`;
    } else {
      repaired = `${before}${block}\n`;
    }
  } else {
    // Only orphan END exists
    const cleaned = normalized.replaceAll(endMarker, '').trimEnd();
    repaired = cleaned ? `${cleaned}\n\n${block}\n` : `${block}\n`;
  }

  return vaultService.upsertNote(relPath, repaired);
}
