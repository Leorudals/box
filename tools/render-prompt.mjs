#!/usr/bin/env node
// 사용법:
//   node tools/render-prompt.mjs <업종 폴더> <답변 파일.yaml>          지시문 출력
//   node tools/render-prompt.mjs <업종 폴더> <답변 파일.yaml> --diagnosis  무료 진단 결과 출력
//   node tools/render-prompt.mjs <업종 폴더> --check                    설정 파일 검사
import { loadIndustry, loadSample, renderPrompt, toMarkdown, diagnose, validateIndustry } from './lib/engine.mjs';

const [dir, file, ...flags] = process.argv.slice(2);
if (!dir) {
  console.error('사용법: node tools/render-prompt.mjs <업종 폴더> <답변 파일.yaml> [--diagnosis]');
  process.exit(1);
}
const config = loadIndustry(dir);

if (file === '--check') {
  const errors = validateIndustry(config);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
  console.log(`${config.id} v${config.version}: 문제 없음`);
  process.exit(0);
}

const sample = loadSample(file);
if (flags.includes('--diagnosis')) {
  console.log(JSON.stringify(diagnose(config, sample.answers), null, 2));
} else {
  const result = renderPrompt(config, sample.answers, { ai: sample.ai ?? 'pickle', adjustments: sample.adjustments });
  console.log(toMarkdown(config, result, sample.description));
}
