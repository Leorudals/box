#!/usr/bin/env node
// 모든 업종의 답변 묶음(samples/*.yaml)으로 지시문을 다시 만들어 samples/expected/에 저장합니다.
// 설정 파일이나 지시문 틀을 고친 뒤 실행하고, 바뀐 내용을 git diff로 확인하세요.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { loadIndustry, loadSample, renderPrompt, toMarkdown, validateIndustry } from './lib/engine.mjs';
import { ROOT, industryDirs, sampleFiles, expectedFile } from './lib/paths.mjs';

let failed = false;
for (const dir of industryDirs()) {
  const config = loadIndustry(dir);
  const errors = validateIndustry(config);
  if (errors.length) {
    console.error(errors.join('\n'));
    failed = true;
    continue;
  }
  for (const { name, file } of sampleFiles(dir)) {
    const sample = loadSample(file);
    const ai = sample.ai ?? 'pickle';
    const result = renderPrompt(config, sample.answers, { ai, adjustments: sample.adjustments });
    const out = expectedFile(dir, name, ai);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, toMarkdown(config, result, sample.description));
    console.log(`저장: ${relative(ROOT, out)}`);
  }
}
process.exit(failed ? 1 : 0);
