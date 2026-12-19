// The feature Spec Kit is working on, so checks do not guess from file times.
// Spec Kit records it in .specify/feature.json as {"feature_directory": "specs/001-name"} (relative to the project);
// the SPECIFY_FEATURE_DIRECTORY environment variable overrides it. Read-only. Node 20, no dependencies.
import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

// Returns the feature folder name (e.g. "001-name") or null when none is recorded or the file is unreadable.
export function activeFeature({ root = '.', env = process.env } = {}) {
  let dir = env.SPECIFY_FEATURE_DIRECTORY;
  if (!dir) {
    const f = join(root, '.specify', 'feature.json');
    if (!existsSync(f)) return null;
    try { dir = JSON.parse(readFileSync(f, 'utf8')).feature_directory; } catch { return null; }
  }
  if (typeof dir !== 'string' || !dir.trim()) return null;
  const name = basename(dir.replace(/[\\/]+$/, ''));
  return name && name !== '.' && name !== '..' ? name : null;
}
