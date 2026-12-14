import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDatabase } from '../../../apps/server/dist/db/index.js';
import { buildServer } from '../../../apps/server/dist/index.js';
import { parseMarkdownDocument } from '../../../apps/server/dist/vault/markdown.js';
import { VaultPathError, VaultService } from '../../../apps/server/dist/vault/syncService.js';

function setupTempVault() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-vault-test-'));
  const vaultDir = path.join(base, 'vault');
  const ttrpgDir = path.join(base, 'ttrpg');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(path.join(ttrpgDir, 'context'), { recursive: true });

  const campaignRaw = [
    '# Campaign Context',
    '',
    '## System & Setting',
    '- **System**: D&D 5e',
    '- **Setting**: Forgotten Realms',
    '',
    '## Active Quests & Important NPCs',
    '- Find the Obsidian Shard in [[Dragon Keep]]',
    '',
  ].join('\n');

  fs.writeFileSync(path.join(ttrpgDir, 'campaign-context.md'), campaignRaw, 'utf8');
  fs.writeFileSync(
    path.join(ttrpgDir, 'context', 'lore.md'),
    '---\ntitle: Lore of the Dragón\ntags: [lore, dragon]\n---\nEl Dragón de Fuego sleeps beneath [[Dragon Keep]].\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(ttrpgDir, 'context', 'session-zero.txt'),
    'Session zero notes without frontmatter.\n',
    'utf8',
  );

  return {
    base,
    vaultDir,
    ttrpgDir,
    campaignRaw,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

test('Vault Sync: bidirectional Markdown + frontmatter + wikilinks + JSON-Canvas + conflict copies + FTS5 diacritics + TTRPG import', async () => {
  const tmp = setupTempVault();
  const db = initDatabase(':memory:');
  const vault = new VaultService(db, {
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
  });

  try {
    // 1. Initial sync + TTRPG fixture import
    const initialReport = await vault.sync({ importTtrpg: true });
    assert.equal(initialReport.ttrpgImported, 3);

    const importedCampaign = vault.getNote('ttrpg/campaign-context.md');
    assert.ok(importedCampaign);
    assert.equal(importedCampaign.sourceOrigin, 'ttrpg');
    assert.equal(
      fs.readFileSync(path.join(tmp.vaultDir, 'ttrpg', 'campaign-context.md'), 'utf8'),
      tmp.campaignRaw,
    );

    // Idempotent second import does not duplicate or alter
    const secondTtrpgCount = await vault.importTtrpg();
    assert.equal(secondTtrpgCount, 0);

    // 2. Diacritic-insensitive FTS5 search
    const dragonHits = vault.searchNotes('dragon');
    assert.ok(dragonHits.some((h) => h.relPath === 'ttrpg/context/lore.md'));

    // 3. DB -> Disk Markdown write + Disk edit preserving unknown YAML frontmatter & wikilinks
    await vault.upsertNote(
      'notes/dragon-keep.md',
      '---\ntitle: Dragon Keep\ncustom_stat: 42\ntags: [fortress]\n---\nA volcanic citadel.\n',
    );
    const keepDiskPath = path.join(tmp.vaultDir, 'notes', 'dragon-keep.md');
    assert.ok(fs.existsSync(keepDiskPath));

    // Edit on disk adding another unknown YAML key + wikilink
    const diskEdited = [
      '---',
      'title: Dragon Keep',
      'custom_stat: 42',
      'x_campaign_tier: 3',
      'tags:',
      '  - fortress',
      '---',
      'A volcanic citadel linked to [[Lore of the Dragón|Lore]] and ![[ttrpg/campaign-context.md]].',
      '',
    ].join('\n');
    fs.writeFileSync(keepDiskPath, diskEdited, 'utf8');

    const afterDiskEdit = await vault.sync();
    assert.equal(afterDiskEdit.updatedFromDisk, 1);

    const dbNote = vault.getNote('notes/dragon-keep.md');
    assert.ok(dbNote);
    assert.equal(dbNote.frontmatter.custom_stat, 42);
    assert.equal(dbNote.frontmatter.x_campaign_tier, 3);

    // Check resolved wikilinks
    const links = vault.listLinks();
    assert.ok(
      links.some(
        (l) =>
          l.sourcePath === 'notes/dragon-keep.md' &&
          l.targetPath === 'ttrpg/context/lore.md' &&
          l.linkType === 'wikilink' &&
          l.aliasText === 'Lore',
      ),
    );
    assert.ok(
      links.some(
        (l) =>
          l.sourcePath === 'ttrpg/campaign-context.md' &&
          l.targetPath === 'notes/dragon-keep.md',
      ),
    );

    // 4. JSON-Canvas 1.0 bidirectional sync preserving unknown fields
    const canvasDiskPath = path.join(tmp.vaultDir, 'boards', 'campaign.canvas');
    fs.mkdirSync(path.dirname(canvasDiskPath), { recursive: true });
    fs.writeFileSync(
      canvasDiskPath,
      JSON.stringify(
        {
          'x-adstratica-layer': 2,
          nodes: [
            {
              id: 'n1',
              type: 'file',
              file: 'notes/dragon-keep.md',
              x: 100,
              y: 200,
              width: 320,
              height: 180,
              xDisplayMode: 'inline',
            },
          ],
          edges: [
            {
              id: 'e1',
              fromNode: 'n1',
              toNode: 'n1',
              xCustomEdge: 'preserved',
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );

    const canvasImport = await vault.sync();
    assert.equal(canvasImport.importedFromDisk, 1);

    const loadedCanvas = vault.getCanvas('boards/campaign.canvas');
    assert.ok(loadedCanvas);
    assert.equal(loadedCanvas.extra['x-adstratica-layer'], 2);
    assert.equal(loadedCanvas.nodes[0].xDisplayMode, 'inline');

    await vault.upsertCanvas('boards/campaign.canvas', {
      ...loadedCanvas.extra,
      nodes: [
        ...(loadedCanvas.nodes as never[]),
        { id: 'n2', type: 'text', text: 'New Note', x: 500, y: 200, width: 200, height: 120 },
      ],
      edges: loadedCanvas.edges as never[],
    });

    const diskCanvasJson = JSON.parse(fs.readFileSync(canvasDiskPath, 'utf8')) as Record<string, unknown>;
    assert.equal(diskCanvasJson['x-adstratica-layer'], 2);
    assert.equal((diskCanvasJson.nodes as unknown[]).length, 2);

    // 5. Conflict preservation: divergent edit on BOTH disk and DB between syncs
    fs.writeFileSync(
      keepDiskPath,
      '---\ntitle: Dragon Keep\ncustom_stat: 99\n---\nDisk side edit.\n',
      'utf8',
    );
    await vault.upsertNote(
      'notes/dragon-keep.md',
      '---\ntitle: Dragon Keep\ncustom_stat: 77\n---\nDB side divergent edit.\n',
      { writeToDisk: false },
    );

    const conflictReport = await vault.sync();
    assert.equal(conflictReport.conflicts.length, 1);
    const conflictAbs = path.join(tmp.vaultDir, conflictReport.conflicts[0].conflictCopyPath);
    assert.ok(fs.existsSync(conflictAbs));
    assert.ok(fs.readFileSync(conflictAbs, 'utf8').includes('DB side divergent edit.'));
    assert.ok(fs.readFileSync(keepDiskPath, 'utf8').includes('Disk side edit.'));

    // 6. Marker-bounded update helper
    await vault.upsertMarkerSection(
      'ttrpg/campaign-context.md',
      'COPILOT_NOTES',
      '- Party arrived at Dragon Keep.',
    );
    const updatedCampaign = vault.getNote('ttrpg/campaign-context.md');
    assert.ok(updatedCampaign?.rawMarkdown.includes('<!-- ADSTRATICA:COPILOT_NOTES:START -->'));
    assert.ok(updatedCampaign?.rawMarkdown.includes('- Party arrived at Dragon Keep.'));
    assert.ok(updatedCampaign?.rawMarkdown.includes('# Campaign Context'));

    // 7. Path traversal guard
    assert.throws(() => vault.resolveSafeVaultPath('../outside.md'), VaultPathError);
    assert.throws(() => vault.resolveSafeVaultPath('/etc/passwd'), VaultPathError);

    // 8. Delete sync
    const deleted = await vault.deleteNote('ttrpg/context/session-zero.md');
    assert.equal(deleted, true);
    assert.equal(fs.existsSync(path.join(tmp.vaultDir, 'ttrpg', 'context', 'session-zero.md')), false);
  } finally {
    vault.stopWatcher();
    db.close();
    tmp.cleanup();
  }
});

test('Vault Security & Parsing: symlink escape blocked, .md/.canvas/dotfile enforced, 4-backtick fences scrubbed, live fs.watch sync + echo suppression', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-vault-sec-'));
  const vaultDir = path.join(base, 'vault');
  const outsideDir = path.join(base, 'outside');
  const ttrpgDir = path.join(base, 'ttrpg');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.md'), '# Outside Secret\n', 'utf8');
  fs.symlinkSync(outsideDir, path.join(vaultDir, 'escape-dir'));
  fs.symlinkSync(path.join(outsideDir, 'secret.md'), path.join(vaultDir, 'escape-file.md'));

  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir,
    ttrpgDir,
    enableWatcher: false,
  });

  try {
    const setupRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      payload: {
        username: 'owner',
        displayName: 'Owner',
        password: 'SuperSecurePassword!2026',
      },
    });
    assert.equal(setupRes.statusCode, 201);
    const token = setupRes.json().token as string;
    const authHeader = { authorization: `Bearer ${token}` };

    // 1. Symlink directory and file escape blocked across GET / PUT / DELETE for notes and canvases
    for (const req of [
      { method: 'PUT' as const, url: '/api/v1/vault/notes/escape-dir/pwned.md', payload: { rawMarkdown: '# pwned' } },
      { method: 'GET' as const, url: '/api/v1/vault/notes/escape-dir/secret.md' },
      { method: 'DELETE' as const, url: '/api/v1/vault/notes/escape-dir/secret.md' },
      { method: 'PUT' as const, url: '/api/v1/vault/notes/escape-file.md', payload: { rawMarkdown: '# pwned file' } },
      { method: 'PUT' as const, url: '/api/v1/vault/canvases/escape-dir/evil.canvas', payload: { nodes: [], edges: [] } },
      { method: 'GET' as const, url: '/api/v1/vault/canvases/escape-dir/evil.canvas' },
      { method: 'DELETE' as const, url: '/api/v1/vault/canvases/escape-dir/evil.canvas' },
    ]) {
      const res = await ctx.app.inject({
        method: req.method,
        url: req.url,
        headers: authHeader,
        payload: req.payload,
      });
      assert.equal(res.statusCode, 400, `Expected 400 on ${req.method} ${req.url}`);
      assert.equal(res.json().code, 'INVALID_PATH');
    }
    assert.equal(fs.existsSync(path.join(outsideDir, 'pwned.md')), false);
    assert.equal(fs.readFileSync(path.join(outsideDir, 'secret.md'), 'utf8'), '# Outside Secret\n');

    // 2. Enforce .md / .canvas extensions and reject dotfiles across note/canvas operations
    for (const invalidNotePath of ['mismatch.txt', 'evil.canvas', '.hidden.md', '.git/config.md', 'dir/.hidden.md']) {
      for (const method of ['PUT', 'GET', 'DELETE'] as const) {
        const res = await ctx.app.inject({
          method,
          url: `/api/v1/vault/notes/${invalidNotePath}`,
          headers: authHeader,
          payload: method === 'PUT' ? { rawMarkdown: '# bad' } : undefined,
        });
        assert.equal(res.statusCode, 400, `Expected 400 on ${method} notes/${invalidNotePath}`);
        assert.equal(res.json().code, 'INVALID_PATH');
      }
    }

    for (const invalidCanvasPath of ['wrong.md', 'plain.json', '.hidden.canvas', '.sub/board.canvas']) {
      for (const method of ['PUT', 'GET', 'DELETE'] as const) {
        const res = await ctx.app.inject({
          method,
          url: `/api/v1/vault/canvases/${invalidCanvasPath}`,
          headers: authHeader,
          payload: method === 'PUT' ? { nodes: [], edges: [] } : undefined,
        });
        assert.equal(res.statusCode, 400, `Expected 400 on ${method} canvases/${invalidCanvasPath}`);
        assert.equal(res.json().code, 'INVALID_PATH');
      }
    }

    // Valid canvas upsert + delete works
    const putCanvas = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/vault/canvases/boards/test.canvas',
      headers: authHeader,
      payload: { nodes: [], edges: [] },
    });
    assert.equal(putCanvas.statusCode, 200);
    const delCanvas = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/vault/canvases/boards/test.canvas',
      headers: authHeader,
    });
    assert.equal(delCanvas.statusCode, 200);
    assert.equal(ctx.vaultService.getCanvas('boards/test.canvas'), null);

    // 3. 4-backtick and 4-tilde nested fenced code blocks must not leak inner [[wikilinks]]
    const nestedMd = [
      '# Fence Test',
      '',
      '````markdown',
      '```',
      '[[not-a-link-4tick]] #not-a-tag',
      '```',
      '````',
      '',
      '~~~~',
      '~~~',
      '[[not-a-link-4tilde]]',
      '~~~',
      '~~~~',
      '',
      'Inline ``[[not-inline-link]]`` and real [[Actual Target]].',
      '',
    ].join('\n');
    const parsed = parseMarkdownDocument(nestedMd, 'notes/fence-test.md');
    assert.deepEqual(
      parsed.links.map((l) => l.targetRaw),
      ['Actual Target'],
    );
    assert.deepEqual(parsed.tags, []);

    // 4. Live VaultService.startWatcher() disk-edit sync + echo suppression
    ctx.vaultService.startWatcher();
    await ctx.vaultService.upsertNote('notes/watched.md', '# Initial Watched\n');
    const watchedAbs = path.join(vaultDir, 'notes', 'watched.md');
    assert.ok(fs.existsSync(watchedAbs));

    // Wait slightly past debounce window to confirm echo suppression creates zero conflicts
    await new Promise((r) => setTimeout(r, 250));
    const conflictCount = ctx.db.prepare(`SELECT COUNT(*) AS cnt FROM vault_conflicts`).get() as { cnt: number };
    assert.equal(Number(conflictCount.cnt), 0);

    // Perform an external disk edit and wait for fs.watch debounce sync to update DB
    fs.writeFileSync(watchedAbs, '# Edited Externally\n', 'utf8');
    let syncedFromWatch = false;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const note = ctx.vaultService.getNote('notes/watched.md');
      if (note?.rawMarkdown === '# Edited Externally\n') {
        syncedFromWatch = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 75));
    }
    assert.equal(syncedFromWatch, true, 'Expected startWatcher() to sync external disk edit into SQLite');
  } finally {
    await ctx.app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
