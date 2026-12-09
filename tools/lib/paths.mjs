import { readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const INDUSTRIES = join(ROOT, 'industries');

export function industryDirs() {
  return readdirSync(INDUSTRIES, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(INDUSTRIES, d.name, 'industry.yaml')))
    .map((d) => join(INDUSTRIES, d.name));
}

// [{ name, file }] 업종 폴더의 samples/*.yaml
export function sampleFiles(dir) {
  const samples = join(dir, 'samples');
  if (!existsSync(samples)) return [];
  return readdirSync(samples)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => ({ name: f.replace(/\.yaml$/, ''), file: join(samples, f) }));
}

export const expectedFile = (dir, sampleName, ai) => join(dir, 'samples', 'expected', `${sampleName}.${ai}.md`);
