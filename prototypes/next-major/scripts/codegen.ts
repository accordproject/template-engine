/**
 * Writes src/generated/types.ts from the engine's base models
 * (src/tooling/codegen.ts). Run with `npm run compile`.
 */
import { writeFileSync } from 'node:fs';
import { modelsFor, REPO_ROOT, repoModelFiles, repoPath } from '../src/engine/models.js';
import { generateTypes } from '../src/tooling/codegen.js';

writeFileSync(repoPath('src/generated/types.ts'), generateTypes({
  models: modelsFor(repoModelFiles()),
  root: REPO_ROOT,
  engineImport: { factories: '../engine/factories.js', self: '../engine/self.js' },
}));
console.log('Generated src/generated/types.ts');
