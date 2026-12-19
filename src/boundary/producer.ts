import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from './canonical.js';

// Hash the distributed runtime without host paths, source maps or test files.
// The CLI has no runtime package dependencies outside Node.
export const buildDigest = (): string => {
  const source = fileURLToPath(new URL('../', import.meta.url));
  const modules = ['boundary', 'domain'].flatMap((folder) => {
    const root = join(source, folder);
    return readdirSync(root).filter((file) => file.endsWith('.js')).sort().map((file) => ({
      path: folder + '/' + file, sha256: sha256(readFileSync(join(root, file)))
    }));
  });
  return sha256(canonicalJson(modules));
};
