#!/usr/bin/env node
// 영상·음성·그림 일을 agy(안티그래비티 CLI)로 제미나이 4 네온에게 맡기고 결과 HTML 한 장을 만든다.
//
//   node tools/gemini/agy-media.mjs check
//   node tools/gemini/agy-media.mjs video <유튜브 주소 | 영상 파일>
//   node tools/gemini/agy-media.mjs audio <음성 파일>
//   node tools/gemini/agy-media.mjs image <장면 설명 | 장면 목록.json> [--max 4]
//        [--style "그림체 설명"] [--ref 기준그림.png,기준그림2.png] [--only 3,5 --into 이전결과폴더]
//        [--size 1200x630] [--save-to public/images] [--name hero] [--format webp|png|jpg] [--quality 80]
//   장면 목록.json: ["장면1", "장면2"] 또는 {"style": "...", "refs": ["..."], "pages": ["장면1", ...]}
//   pages 항목은 {"scene": "...", "name": "hero", "size": "1600x900"}처럼 그림마다 이름·크기를 줄 수도 있다.
//
// 공통 옵션: --model gemini-4-neon-high  --out media-results  --no-open  --timeout-min 90
// 환경 변수: AGY_BIN(기본 agy), AGY_EXTRA_ARGS(agy에 덧붙일 옵션)
// agy 무인 실행 규칙: https://antigravity.google/docs/cli/headless/
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, readdirSync } from 'node:fs';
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
  permissionNotices,
  parseSize,
  aspectHint,
  webFileName,
  WEB_FORMATS,
  HEAVY_KB,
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
const STYLE = opt('style', '');
const REFS = (opt('ref', '') || '').split(',').map((x) => x.trim()).filter(Boolean);
const ONLY = (opt('only', '') || '').split(',').map(Number).filter((n) => n > 0);
const INTO = opt('into', '');
const SIZE = opt('size', '');
const SAVE_TO = opt('save-to', '');
const NAME = opt('name', '');
const FORMAT = (opt('format', 'webp') || 'webp').toLowerCase().replace('jpeg', 'jpg');
const QUALITY = Number(opt('quality', 80));
const PAUSE_SEC = Number(process.env.AGY_PAUSE_SEC ?? 10); // 그림 사이 쉬는 시간
const NO_OPEN = flag('no-open');
const AGY = process.env.AGY_BIN || 'agy';
const EXTRA = (process.env.AGY_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
const [kind, ...rest] = args;
const target = rest.join(' ').trim();

const COMMON_RULES = `
꼭 지킬 것:
- 파일이나 영상을 조각내지 말고 처음부터 끝까지 한 번에 보고 들을 것.
- 못 본 부분이나 못 들은 부분이 있으면 지어내지 말고 unread_note에 적을 것. 다 봤으면 빈 글자.
- 모든 글은 한국어로, 개발 용어 없이 누구나 읽을 수 있게 쓸 것.
- 답은 주어진 형식(JSON 스키마)에 맞출 것.`;

const str = (description) => ({ type: 'string', description });
const strList = (description) => ({ type: 'array', items: { type: 'string' }, description });

const SCHEMAS = {
  video: {
    type: 'object',
    properties: {
      how_watched: { type: 'string', enum: ['파일 통째로', '브라우저 화면만', '못 봄'], description: '영상을 어떻게 봤는지' },
      heard_audio: { type: 'boolean', description: '소리(말·음악·효과음)를 실제로 들었는지' },
      duration_said: str('영상 전체 길이, 예: 0:31'),
      summary: str('한눈에 보기 요약 3~5문장'),
      key_points: strList('이 영상이 효과적인 이유나 원리'),
      scenes: {
        type: 'array',
        items: {
          type: 'object',
          properties: { time: str('예: 0:00-0:04'), seen: str('화면에 보인 것'), said: str('말·자막'), music: str('배경음악 분위기'), sfx: str('효과음') },
          required: ['time', 'seen', 'said', 'music', 'sfx'],
        },
      },
      last_part: str('영상 마지막 장면에 실제로 나온 것'),
      unread_note: str('못 보거나 못 들은 부분. 없으면 빈 글자'),
    },
    required: ['how_watched', 'heard_audio', 'duration_said', 'summary', 'key_points', 'scenes', 'last_part', 'unread_note'],
  },
  audio: {
    type: 'object',
    properties: {
      duration_said: str('음성 전체 길이, 예: 1:52:03'),
      summary: str('전체 요약 5~8문장'),
      key_points: strList('핵심 내용'),
      sections: {
        type: 'array',
        items: { type: 'object', properties: { time: str('예: 0:00-10:00'), summary: str('이 구간 요약') }, required: ['time', 'summary'] },
      },
      last_part: str('마지막 1분에 실제로 나온 말'),
      unread_note: str('못 들은 부분. 없으면 빈 글자'),
    },
    required: ['duration_said', 'summary', 'key_points', 'sections', 'last_part', 'unread_note'],
  },
  image: {
    type: 'object',
    properties: {
      saved_file: str('저장한 그림 파일 경로'),
      image_agent: str('그림을 그린 도구나 모델 이름'),
      missing: strList('다시 그려야 할 만큼 큰 차이만: 장면에 있어야 할 인물이나 중요한 물건이 빠짐, 동작이나 표정이 장면과 다름, 옷 색이 바뀌어 다른 인물처럼 보임'),
      small_diffs: strList('그대로 써도 되는 작은 차이: 머리끈·단추·장식 같은 작은 소품, 가려진 부분, 구도 때문에 화면 밖에 나간 배경'),
    },
    required: ['saved_file', 'image_agent', 'missing', 'small_diffs'],
  },
};

function videoPrompt(src) {
  return `다음 영상을 직접 보고 들어서 분석해 줘: ${src}
장면마다 화면에 보인 것, 말·자막, 배경음악, 효과음을 나눠 정리해 줘.
${COMMON_RULES}`;
}

function audioPrompt(src) {
  return `다음 음성 파일을 처음부터 끝까지 듣고 요약해 줘: ${src}
전체 요약, 핵심 내용, 구간별 요약을 만들어 줘.
${COMMON_RULES}`;
}

function imagePrompt(scene, file, { style, refs, size }) {
  const lines = [`다음 장면을 그림 한 장으로 그려서 ${file} 파일로 저장해 줘. 그림 생성 도구(나노 바나나 3)를 써.`];
  if (size) {
    lines.push(`그림 크기와 비율: ${aspectHint(size)}. 그림 생성 도구에서 이 비율에 가장 가까운 설정을 고를 것.`);
    lines.push('나중에 정확한 크기로 잘라 쓰므로, 중요한 인물과 물건은 가운데 두고 가장자리는 잘려도 괜찮게 그릴 것.');
  }
  if (style) lines.push(`모든 그림에 똑같이 지킬 그림체와 인물 모습: ${style}`);
  if (refs.length) {
    lines.push(`기준 그림: ${refs.join(', ')}`);
    lines.push('기준 그림을 그림 생성 도구에 참고 이미지로 넣어서, 인물의 얼굴·머리 모양·옷 색·그림체를 기준 그림과 똑같이 맞출 것.');
  }
  lines.push('그림 안에 글자는 넣지 말 것 (글은 책이나 웹페이지에 따로 넣는다).');
  lines.push(`장면: ${scene}`);
  lines.push(
    '저장한 뒤 그림을 직접 보고 장면 설명' + (refs.length ? '·기준 그림' : '') + '과 대조해 줘. ' +
      '아이가 책을 보다 알아챌 만큼 큰 차이(인물이나 중요한 물건이 빠짐, 동작·표정이 다름, 옷 색이 바뀌어 다른 사람처럼 보임)만 missing에 적고, ' +
      '작은 소품·장식·가려진 부분·화면 밖으로 나간 배경 같은 작은 차이는 small_diffs에 적어 줘. 장면 설명에 없는 것은 차이로 치지 마.',
  );
  return lines.join('\n');
}

function runAgy(prompt, logFile, schemaFile) {
  const cmd = [
    ...EXTRA,
    '-p', prompt,
    '--model', MODEL,
    '--output-format', 'stream-json',
    '--print-timeout', `${TIMEOUT_MIN}m`,
    ...(schemaFile ? ['--json-schema', schemaFile] : []),
  ];
  return new Promise((resolvePromise) => {
    const child = spawn(AGY, cmd, { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    // agy의 --print-timeout이 먼저 끝내야 정상. 혹시 멈추면 5분 더 기다린 뒤 끊는다.
    const timer = setTimeout(() => {
      err += `\n${TIMEOUT_MIN + 5}분이 지나 멈췄습니다.`;
      child.kill('SIGTERM');
    }, (TIMEOUT_MIN + 5) * 60 * 1000);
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

// 실행 한 번의 결과를 정리한다. 실패 이유와 조용히 거절된 권한까지 모은다.
function summarize(r) {
  const parsed = parseStream(r.out);
  const denied = permissionNotices(r.err);
  const problems = [];
  if (r.code !== 0) problems.push(`종료 코드 ${r.code}`);
  if (parsed.error) problems.push(parsed.error);
  if (r.code !== 0 && !parsed.error && r.err.trim()) problems.push(r.err.trim().slice(0, 300));
  problems.push(...parsed.toolErrors, ...denied.map((d) => `권한 거절: ${d}`));
  const data = parsed.structured ?? extractJson(parsed.text);
  return { ...parsed, data, problems, denied };
}

function writeSchema(dir, name) {
  const file = join(dir, `${name}-schema.json`);
  writeFileSync(file, JSON.stringify(SCHEMAS[name], null, 2));
  return relative(process.cwd(), file);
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
    const sum = summarize(r);
    console.log(`실제로 답한 모델: ${sum.status === 'SUCCESS' ? sum.models.join(', ') || '(기록에 없음)' : '(실패라 확인 못 함)'}`);
    console.log(`응답: ${sum.text.trim() || '(없음)'}`);
    for (const p of sum.problems) console.log(`문제: ${p}`);
    const ok = r.code === 0 && sum.status === 'SUCCESS' && sum.text.includes('연결 확인');
    console.log(ok ? '결과: 연결됨' : '결과: 연결 안 됨. docs/gemini-media-setup.md의 "문제가 생기면"을 보세요.');
    process.exit(ok ? 0 : 1);
  }

  if (INTO && (kind !== 'image' || !existsSync(INTO))) throw new Error('--into는 그림을 다시 그릴 때 이전 결과 폴더를 지정하는 옵션입니다');
  const dir = INTO ? resolve(INTO) : join(OUT_ROOT, `${stamp()}-${kind}`);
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
    const r = await runAgy(prompt, logFile, writeSchema(dir, kind));
    const sum = summarize(r);
    evidence['agy 종료 상태'] = `${sum.status} (종료 코드 ${r.code})`;
    if (sum.problems.length) evidence['agy 문제'] = sum.problems.join(' / ');
    const checks = buildChecks({
      kind,
      models: sum.status === 'SUCCESS' ? sum.models : [],
      expectedModel: MODEL,
      data: sum.data,
      fileSec,
      unreadable: sum.problems.join(' / '),
    });
    return finish(dir, { kind, source, checks, data: sum.data, rawText: sum.text || r.err, evidence });
  }

  // image
  let scenes;
  let style = STYLE;
  let refs = REFS;
  if (target.endsWith('.json') && existsSync(target)) {
    const spec = JSON.parse(readFileSync(target, 'utf8'));
    scenes = Array.isArray(spec) ? spec : spec.pages;
    if (!Array.isArray(scenes)) throw new Error('장면 목록 JSON은 ["장면1", ...] 또는 {"style": "...", "refs": [...], "pages": ["장면1", ...]} 형태여야 합니다');
    if (!Array.isArray(spec)) {
      style = style || spec.style || '';
      refs = refs.length ? refs : spec.refs ?? [];
    }
  } else {
    scenes = [target];
  }
  for (const ref of refs) if (!existsSync(ref)) throw new Error(`기준 그림이 없습니다: ${ref}`);
  if (!WEB_FORMATS.includes(FORMAT)) throw new Error(`--format은 ${WEB_FORMATS.join(', ')} 중 하나여야 합니다`);
  // 쪽 번호는 원래 순서를 지킨다. --only면 그 쪽만 다시 그린다.
  let jobs = scenes.map((item, i) => {
    const o = typeof item === 'string' ? { scene: item } : item;
    if (!o?.scene) throw new Error(`${i + 1}번째 장면에 scene이 없습니다`);
    return {
      index: i + 1,
      scene: o.scene,
      name: o.name ?? (scenes.length === 1 ? NAME : NAME ? `${NAME}-${i + 1}` : ''),
      size: parseSize(o.size ?? SIZE),
    };
  });
  const wantsWeb = Boolean(SAVE_TO) || jobs.some((j) => j.size);
  if (wantsWeb && spawnSync('ffmpeg', ['-version']).status !== 0) {
    throw new Error('크기 맞추기와 웹용 변환에는 ffmpeg가 필요합니다. 맥은 brew install ffmpeg로 설치하세요.');
  }
  if (ONLY.length) jobs = jobs.filter((j) => ONLY.includes(j.index));
  if (jobs.length > MAX_IMAGES) {
    throw new Error(`그림 ${jobs.length}장을 요청했는데 한 번에 ${MAX_IMAGES}장까지로 막혀 있습니다. 사용 한도를 확인하고 --max ${jobs.length}를 붙여 다시 실행하세요.`);
  }
  if (refs.length) evidence['기준 그림'] = refs.join(', ');
  if (style) evidence['공통 그림체'] = style;
  const images = [];
  const models = new Set();
  const schema = writeSchema(dir, 'image');
  for (const [i, { index, scene, name, size }] of jobs.entries()) {
    const file = relative(process.cwd(), join(dir, `scene-${index}.png`));
    let result = { index, prompt: scene, error: '시도 안 함' };
    // 다시 그리는 쪽은 이전 그림을 지우지 않고 이름만 바꿔 남긴다.
    const old = findImage(dir, index);
    if (old) renameSync(old, join(dir, `old-${stamp()}-${basename(old)}`));
    // 서버 용량 부족으로 실패하는 일이 있어 20초·60초·120초 쉬고 다시 시도한다.
    for (const [attempt, waitSec] of [[1, 0], [2, 20], [3, 60], [4, 120]]) {
      if (waitSec) {
        console.error(`장면 ${index} 실패. ${waitSec}초 쉬고 다시 시도합니다 (${attempt}/4)`);
        await sleep(waitSec * 1000);
      }
      const r = await runAgy(imagePrompt(scene, file, { style, refs, size }), logFile, schema);
      const sum = summarize(r);
      if (sum.status === 'SUCCESS') sum.models.forEach((m) => models.add(m));
      sum.subagents.forEach((m) => models.add(`그림 담당: ${m}`));
      const info = sum.data ?? {};
      if (info.image_agent) models.add(`그림 담당: ${info.image_agent}`);
      const saved = findImage(dir, index);
      if (saved) {
        result = { index, prompt: scene, file: basename(saved), missing: Array.isArray(info.missing) ? info.missing : undefined, smallDiffs: Array.isArray(info.small_diffs) ? info.small_diffs : [], attempts: attempt };
        if (wantsWeb) result.web = makeWebImage(saved, { dir, index, name, size });
        break;
      }
      result = { index, prompt: scene, error: sum.problems.join(' / ').slice(0, 300) || '그림 파일이 저장되지 않음' };
      // 권한 거절이나 한도 초과는 기다려도 풀리지 않으니 다시 시도하지 않는다.
      if (sum.denied.length || /quota|limit|한도/i.test(result.error)) break;
    }
    images.push(result);
    if (i < jobs.length - 1) await sleep(PAUSE_SEC * 1000); // 연달아 몰아서 요청하지 않기
  }
  const ok = images.filter((x) => x.file);
  const failed = images.filter((x) => !x.file);
  evidence['그림 시도 횟수'] = images.map((x) => `장면 ${x.index}: ${x.attempts ? `${x.attempts}번째에 성공` : '실패'}`).join(', ');
  const checks = buildChecks({ kind, models: [...models], expectedModel: MODEL, images: ok, missingImages: failed });
  for (const img of ok.filter((x) => x.web)) {
    const w = img.web;
    checks.push(
      w.error
        ? { label: `장면 ${img.index} 웹용 파일`, value: `만들지 못함: ${w.error}`, ok: false }
        : {
            label: `장면 ${img.index} 웹용 파일`,
            value: `${w.path} (${w.width}×${w.height}, ${w.kb}KB${w.kb > HEAVY_KB ? ', 무거움: 품질을 낮추거나 크기를 줄이세요' : ''})${w.replaced ? ` · 원래 있던 파일은 ${w.replaced}로 옮김` : ''}`,
            ok: w.kb > HEAVY_KB ? null : true,
          },
    );
  }
  return finish(dir, { kind, source: ONLY.length ? `장면 ${ONLY.join(', ')}번 다시 그림` : `장면 ${jobs.length}개`, checks, images, evidence });
}

// 정확한 크기로 가운데를 잘라 내고 웹용 형식으로 바꿔 저장한다. 원본은 결과 폴더에 그대로 남는다.
function makeWebImage(src, { dir, index, name, size }) {
  const destDir = resolve(SAVE_TO || join(dir, 'web'));
  mkdirSync(destDir, { recursive: true });
  const dest = join(destDir, webFileName(name, index, FORMAT));
  let replaced;
  if (existsSync(dest)) {
    // 프로젝트에 이미 있던 그림은 지우지 않고 결과 폴더로 옮겨 둔다.
    replaced = relative(process.cwd(), join(dir, `replaced-${stamp()}-${basename(dest)}`));
    renameSync(dest, replaced);
  }
  const vf = size ? [`scale=${size.w}:${size.h}:force_original_aspect_ratio=increase`, `crop=${size.w}:${size.h}`] : [];
  const codec = FORMAT === 'webp' ? ['-c:v', 'libwebp', '-quality', String(QUALITY)] : FORMAT === 'jpg' ? ['-q:v', String(Math.round(2 + ((100 - QUALITY) / 100) * 10))] : [];
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, ...(vf.length ? ['-vf', vf.join(',')] : []), '-frames:v', '1', ...codec, dest], { encoding: 'utf8' });
  if (r.status !== 0 || !existsSync(dest)) return { error: (r.stderr || 'ffmpeg 실패').trim().slice(0, 200) };
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', dest], { encoding: 'utf8' });
  const [width, height] = probe.stdout.trim().split(',').map(Number);
  return { path: relative(process.cwd(), dest), abs: dest, width, height, kb: Math.round(statSync(dest).size / 1024), replaced };
}

function findImage(dir, index) {
  const hit = readdirSync(dir).find((f) => f.startsWith(`scene-${index}.`) && ['.png', '.jpg', '.jpeg', '.webp'].includes(extname(f).toLowerCase()));
  return hit ? join(dir, hit) : null;
}

function finish(dir, report) {
  const html = renderReport({ ...report, createdAt: new Date().toLocaleString('ko-KR') });
  const file = join(dir, INTO ? `report-redraw-${stamp()}.html` : 'report.html');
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
