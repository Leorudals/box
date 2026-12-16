#!/usr/bin/env node
// 영상·음성·그림 일을 agy(안티그래비티 CLI)로 제미나이 4 네온에게 맡기고 결과 HTML 한 장을 만든다.
//
//   node tools/gemini/agy-media.mjs check
//   node tools/gemini/agy-media.mjs video <유튜브 주소 | 영상 파일>
//   node tools/gemini/agy-media.mjs audio <음성 파일>
//   node tools/gemini/agy-media.mjs image <장면 설명 | 장면 목록.json> [--max 4]
//
// 공통 옵션: --model gemini-4-neon-high  --out media-results  --no-open  --timeout-min 90
// 환경 변수: AGY_BIN(기본 agy), AGY_EXTRA_ARGS(agy에 덧붙일 옵션, 예: 자동 승인 옵션)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import {
  DEFAULT_MODEL,
  MAX_UPLOAD_BYTES,
  audioBitrateFor,
  buildChecks,
  extractJson,
  formatDuration,
  isUrl,
  parseStream,
} from './lib.mjs';
import { renderReport } from './report.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};

const MODEL = opt('model', process.env.AGY_MODEL || DEFAULT_MODEL);
const OUT_ROOT = resolve(opt('out', 'media-results'));
const TIMEOUT_MIN = Number(opt('timeout-min', 90));
const MAX_IMAGES = Number(opt('max', 4));
const NO_OPEN = flag('no-open');
const AGY = process.env.AGY_BIN || 'agy';
const EXTRA = (process.env.AGY_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
const [kind, ...rest] = args;
const target = rest.join(' ').trim();

const COMMON_RULES = `
꼭 지킬 것:
- 파일이나 영상을 조각내지 말고 처음부터 끝까지 한 번에 보고 들을 것.
- 못 본 부분이나 못 들은 부분이 있으면 지어내지 말고 unread_note에 적을 것.
- 모든 글은 한국어로, 개발 용어 없이 누구나 읽을 수 있게 쓸 것.
- 답은 아래 JSON 하나만. 앞뒤에 다른 말을 붙이지 말 것.`;

function videoPrompt(src) {
  return `다음 영상을 직접 보고 들어서 분석해 줘: ${src}
${COMMON_RULES}
{
  "how_watched": "파일 통째로" | "브라우저 화면만" | "못 봄",
  "heard_audio": true | false,
  "duration_said": "영상 전체 길이 (예: 0:31)",
  "summary": "한눈에 보기 요약 3~5문장",
  "key_points": ["이 영상이 효과적인 이유나 원리"],
  "scenes": [{"time": "0:00-0:04", "seen": "화면에 보인 것", "said": "말·자막", "music": "배경음악 분위기", "sfx": "효과음"}],
  "last_part": "영상 마지막 장면에 실제로 나온 것",
  "unread_note": ""
}`;
}

function audioPrompt(src) {
  return `다음 음성 파일을 처음부터 끝까지 들고 요약해 줘: ${src}
${COMMON_RULES}
{
  "duration_said": "음성 전체 길이 (예: 1:52:03)",
  "summary": "전체 요약 5~8문장",
  "key_points": ["핵심 내용"],
  "sections": [{"time": "0:00-10:00", "summary": "이 구간 요약"}],
  "last_part": "마지막 1분에 실제로 나온 말",
  "unread_note": ""
}`;
}

function imagePrompt(scene, file) {
  return `다음 장면을 그림 한 장으로 그려서 ${file} 파일로 저장해 줘. 그림 생성 도구(나노 바나나 3)를 써.
장면: ${scene}
저장한 뒤 그림을 직접 보고 장면 설명과 대조해서, 아래 JSON 하나만 답해 줘.
{"saved_file": "${file}", "image_agent": "그림을 그린 도구나 모델 이름", "missing": ["장면 설명에 있는데 그림에 빠진 인물·소품·동작"]}`;
}

function runAgy(prompt, logFile) {
  const cmd = [...EXTRA, '-p', prompt, '--model', MODEL, '--output-format', 'stream-json'];
  return new Promise((resolvePromise) => {
    const child = spawn(AGY, cmd, { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      err += `\n${TIMEOUT_MIN}분이 지나 멈췄습니다.`;
      child.kill('SIGTERM');
    }, TIMEOUT_MIN * 60 * 1000);
    child.stdout.on('data', (d) => {
      out += d;
      process.stderr.write('.');
    });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolvePromise({ code: -1, out, err: e.code === 'ENOENT' ? `'${AGY}' 명령을 찾지 못했습니다. agy가 설치되어 있는지 확인하세요.` : String(e) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      process.stderr.write('\n');
      writeFileSync(logFile, out + (err ? `\n# stderr\n${err}` : ''), { flag: 'a' });
      resolvePromise({ code, out, err });
    });
  });
}

function probeSeconds(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  const n = parseFloat(r.stdout);
  return Number.isFinite(n) ? n : null;
}

// 100MB가 넘으면 길이는 그대로, 음질·화질만 낮춘 사본을 만든다. 자르지 않는다.
function shrinkIfNeeded(file, dir, kindName, seconds) {
  const size = statSync(file).size;
  if (size <= MAX_UPLOAD_BYTES) return { file, note: `원본 그대로 (${(size / 1048576).toFixed(1)}MB)` };
  const out = join(dir, `sent-copy${kindName === 'audio' ? '.mp3' : '.mp4'}`);
  const ff =
    kindName === 'audio'
      ? ['-y', '-i', file, '-vn', '-ac', '1', '-ar', '22050', '-b:a', `${audioBitrateFor(seconds)}k`, out]
      : ['-y', '-i', file, '-vf', 'scale=-2:480', '-c:v', 'libx264', '-crf', '32', '-preset', 'veryfast', '-c:a', 'aac', '-b:a', '64k', out];
  console.error(`파일이 ${(size / 1048576).toFixed(0)}MB라 길이는 그대로 두고 품질만 낮춘 사본을 만듭니다...`);
  const r = spawnSync('ffmpeg', ff, { stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.status !== 0 || !existsSync(out)) throw new Error(`사본 만들기 실패. ffmpeg가 설치되어 있는지 확인하세요.\n${r.stderr}`);
  const newSize = statSync(out).size;
  if (newSize > MAX_UPLOAD_BYTES) throw new Error(`사본도 ${(newSize / 1048576).toFixed(0)}MB라 100MB를 넘습니다. 자르지 않는 원칙이라 멈춥니다.`);
  return { file: out, note: `원본 ${(size / 1048576).toFixed(0)}MB → 품질만 낮춘 사본 ${(newSize / 1048576).toFixed(0)}MB (길이 그대로)` };
}

const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function openFile(file) {
  if (NO_OPEN) return;
  const opener = process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]] : ['xdg-open', [file]];
  spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function main() {
  if (!['check', 'video', 'audio', 'image'].includes(kind) || (kind !== 'check' && !target)) {
    console.error('쓰는 법: node tools/gemini/agy-media.mjs <check|video|audio|image> <대상>');
    process.exit(2);
  }

  if (kind === 'check') {
    const dir = join(OUT_ROOT, `${stamp()}-check`);
    mkdirSync(dir, { recursive: true });
    const r = await runAgy("응답에 '연결 확인'이라고만 적어 줘.", join(dir, 'agy-log.jsonl'));
    const parsed = parseStream(r.out);
    console.log(`실제로 답한 모델: ${parsed.models.join(', ') || '(기록에 없음)'}`);
    console.log(`응답: ${parsed.text.trim() || '(없음)'}`);
    if (r.code !== 0 || parsed.error) console.log(`문제: ${parsed.error || r.err.trim()}`);
    const ok = r.code === 0 && parsed.text.includes('연결 확인');
    console.log(ok ? '결과: 연결됨' : '결과: 연결 안 됨. docs/gemini-media-setup.md의 "문제가 생기면"을 보세요.');
    process.exit(ok ? 0 : 1);
  }

  const dir = join(OUT_ROOT, `${stamp()}-${kind}`);
  mkdirSync(dir, { recursive: true });
  const logFile = join(dir, 'agy-log.jsonl');
  const evidence = { 'agy 기록 원본': relative(dir, logFile), '요청 모델': MODEL };
  let source = target;
  let fileSec = null;

  if (kind === 'video' || kind === 'audio') {
    let sendPath = target;
    if (!isUrl(target)) {
      if (!existsSync(target)) throw new Error(`파일이 없습니다: ${target}`);
      fileSec = probeSeconds(target);
      const shrunk = shrinkIfNeeded(target, dir, kind, fileSec);
      sendPath = relative(process.cwd(), shrunk.file) || shrunk.file;
      evidence['보낸 파일'] = shrunk.note;
      evidence['파일 길이 (ffprobe)'] = formatDuration(fileSec);
      source = basename(target);
    } else {
      evidence['파일 길이'] = '유튜브 주소라 직접 재지 못함. 제미나이가 말한 길이를 영상 페이지와 맞춰 보세요';
    }
    const prompt = kind === 'video' ? videoPrompt(sendPath) : audioPrompt(sendPath);
    writeFileSync(join(dir, 'request.txt'), prompt);
    console.error(`제미나이에게 ${kind === 'video' ? '영상 분석' : '음성 요약'}을 맡겼습니다. 몇 분 걸릴 수 있으니 끝까지 기다립니다`);
    const r = await runAgy(prompt, logFile);
    const parsed = parseStream(r.out);
    const data = extractJson(parsed.text);
    evidence['agy 종료 코드'] = r.code;
    if (parsed.error || r.code !== 0) evidence['agy 오류'] = parsed.error || r.err.trim().slice(0, 500);
    const checks = buildChecks({
      kind,
      models: parsed.models,
      expectedModel: MODEL,
      data,
      fileSec,
      unreadable: r.code !== 0 ? `agy가 오류로 끝남 (${parsed.error || r.err.trim().slice(0, 120)})` : '',
    });
    return finish(dir, { kind, source, checks, data, rawText: parsed.text || r.err, evidence });
  }

  // image
  let scenes;
  if (target.endsWith('.json') && existsSync(target)) {
    scenes = JSON.parse(readFileSync(target, 'utf8'));
    if (!Array.isArray(scenes)) throw new Error('장면 목록 JSON은 ["장면1 설명", "장면2 설명"] 형태여야 합니다');
  } else {
    scenes = [target];
  }
  scenes = scenes.slice(0, MAX_IMAGES);
  const images = [];
  const models = new Set();
  for (const [i, scene] of scenes.entries()) {
    const index = i + 1;
    const file = relative(process.cwd(), join(dir, `scene-${index}.png`));
    let result = { index, prompt: scene, error: '시도 안 함' };
    // 서버 용량 부족으로 실패하는 일이 있어 20초·60초·120초 쉬고 다시 시도한다.
    for (const [attempt, waitSec] of [[1, 0], [2, 20], [3, 60], [4, 120]]) {
      if (waitSec) {
        console.error(`장면 ${index} 실패. ${waitSec}초 쉬고 다시 시도합니다 (${attempt}/4)`);
        await sleep(waitSec * 1000);
      }
      const r = await runAgy(imagePrompt(scene, file), logFile);
      const parsed = parseStream(r.out);
      parsed.models.forEach((m) => models.add(m));
      const info = extractJson(parsed.text) ?? {};
      if (info.image_agent) models.add(info.image_agent);
      const saved = findImage(dir, index);
      if (saved) {
        result = { index, prompt: scene, file: basename(saved), missing: Array.isArray(info.missing) ? info.missing : undefined, attempts: attempt };
        break;
      }
      result = { index, prompt: scene, error: parsed.error || r.err.trim().slice(0, 200) || '그림 파일이 저장되지 않음' };
    }
    images.push(result);
    if (i < scenes.length - 1) await sleep(10_000); // 연달아 몰아서 요청하지 않기
  }
  const ok = images.filter((x) => x.file);
  const failed = images.filter((x) => !x.file);
  evidence['그림 시도 횟수'] = images.map((x) => `장면 ${x.index}: ${x.attempts ?? '4회 모두 실패'}`).join(', ');
  const checks = buildChecks({ kind, models: [...models], expectedModel: MODEL, images: ok, missingImages: failed });
  return finish(dir, { kind, source: `장면 ${scenes.length}개`, checks, images, evidence });
}

function findImage(dir, index) {
  const hit = readdirSync(dir).find((f) => f.startsWith(`scene-${index}.`) && ['.png', '.jpg', '.jpeg', '.webp'].includes(extname(f).toLowerCase()));
  return hit ? join(dir, hit) : null;
}

function finish(dir, report) {
  const html = renderReport({ ...report, createdAt: new Date().toLocaleString('ko-KR') });
  const file = join(dir, 'report.html');
  writeFileSync(file, html);
  const bad = report.checks.filter((c) => c.ok === false);
  console.log(`결과: ${file}`);
  for (const c of report.checks) console.log(`  ${c.ok === true ? '✔' : c.ok === false ? '✘' : '?'} ${c.label}: ${c.value}`);
  openFile(file);
  process.exit(bad.length ? 1 : 0);
}

main().catch((e) => {
  console.error(`멈춤: ${e.message}`);
  process.exit(1);
});
