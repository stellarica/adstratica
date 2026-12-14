import fs from 'node:fs';
import path from 'node:path';

export interface TtrpgSourceFile {
  vaultRelPath: string;
  externalAbsPath: string;
  content: string;
}

function walkContextDir(dir: string, rootDir: string, out: TtrpgSourceFile[]): void {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const absPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkContextDir(absPath, rootDir, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === '.md' || ext === '.txt') {
        const rel = path.relative(rootDir, absPath).split(path.sep).join('/');
        const vaultRel = ext === '.txt' ? `ttrpg/${rel.slice(0, -4)}.md` : `ttrpg/${rel}`;
        const content = fs.readFileSync(absPath, 'utf8');
        out.push({
          vaultRelPath: vaultRel,
          externalAbsPath: absPath,
          content,
        });
      }
    }
  }
}

export function scanTtrpgDirectory(ttrpgDir: string): TtrpgSourceFile[] {
  if (!ttrpgDir || !fs.existsSync(ttrpgDir)) {
    return [];
  }

  const files: TtrpgSourceFile[] = [];
  const campaignContext = path.join(ttrpgDir, 'campaign-context.md');
  if (fs.existsSync(campaignContext) && fs.statSync(campaignContext).isFile()) {
    files.push({
      vaultRelPath: 'ttrpg/campaign-context.md',
      externalAbsPath: campaignContext,
      content: fs.readFileSync(campaignContext, 'utf8'),
    });
  }

  const contextDir = path.join(ttrpgDir, 'context');
  if (fs.existsSync(contextDir) && fs.statSync(contextDir).isDirectory()) {
    walkContextDir(contextDir, ttrpgDir, files);
  }

  return files;
}
