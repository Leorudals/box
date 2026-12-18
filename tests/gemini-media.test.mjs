import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, existsSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  parseStream,
  permissionNotices,
  extractJson,
  audioBitrateFor,
  parseSpokenDuration,
  durationsAgree,
  buildChecks,
  formatDuration,
  parseSize,
  aspectHint,
  webFileName,
} from '../tools/gemini/lib.mjs';
import { renderReport } from '../tools/gemini/report.mjs';
import { ROOT } from '../tools/lib/paths.mjs';

describe('제미나이 미디어: 기록 읽기', () => {
  test('공식 stream-json에서 모델·답·구조화된 결과를 뽑음', () => {
    const raw = [
      '{"event":"init","conversation_id":"c","init":{"model":"gemini-4-neon-high","permission_mode":"auto"}}',
      '{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"연결 "}}',
      '{"event":"step_update","step_update":{"step_type":"tool","subagent_info":{"subagents":[{"type_name":"image-agent"}]}}}',
      '잡음 줄',
      '{"event":"result","result":{"status":"SUCCESS","response":"연결 확인","structured_output":{"a":1}}}',
    ].join('\n');
    const p = parseStream(raw);
    assert.deepEqual(p.models, ['gemini-4-neon-high']);
    assert.deepEqual(p.subagents, ['image-agent']);
    assert.equal(p.text, '연결 확인');
    assert.deepEqual(p.structured, { a: 1 });
    assert.equal(p.status, 'SUCCESS');
    assert.equal(p.error, null);
  });

  test('실패 상태와 오류 문구를 그대로 가져옴', () => {
    const p = parseStream('{"event":"result","result":{"status":"ERROR","response":"","error":"invalid model selection"}}');
    assert.equal(p.status, 'ERROR');
    assert.equal(p.error, 'invalid model selection');
  });

  test('끝 결과가 없으면 문제로 봄', () => {
    const p = parseStream('{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"가"}}');
    assert.equal(p.text, '가');
    assert.match(p.error, /끝 결과/);
  });

  test('조용히 거절된 권한 안내를 찾아냄', () => {
    assert.equal(permissionNotices('progress...\nnotice: write_to_file was soft-denied\n').length, 1);
    assert.equal(permissionNotices('progress only').length, 0);
  });

  test('코드 울타리 안의 JSON도 꺼냄', () => {
    assert.deepEqual(extractJson('설명\n```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(extractJson('{"b":[1,2]}'), { b: [1, 2] });
    assert.equal(extractJson('JSON 없음'), null);
  });
});

describe('제미나이 미디어: 길이와 용량', () => {
  test('말한 길이를 초로 바꿈', () => {
    assert.equal(parseSpokenDuration('1:52:03'), 6723);
    assert.equal(parseSpokenDuration('0:31'), 31);
    assert.equal(parseSpokenDuration('1시간 50분'), 6600);
    assert.equal(parseSpokenDuration('30초'), 30);
    assert.equal(parseSpokenDuration('모름'), null);
  });

  test('길이 비교는 10% 또는 5초까지 봐줌', () => {
    assert.equal(durationsAgree(6600, 6700), true);
    assert.equal(durationsAgree(6600, 3000), false);
    assert.equal(durationsAgree(30, 34), true);
    assert.equal(durationsAgree(null, 30), null);
  });

  test('2시간 음성은 100MB 안에 들어가는 비트레이트로 낮춤', () => {
    const sec = 2 * 3600;
    const kbps = audioBitrateFor(sec);
    assert.ok((kbps * 1000 * sec) / 8 < 100 * 1024 * 1024, `${kbps}kbps면 100MB를 넘음`);
    assert.ok(kbps >= 16);
  });

  test('시간 표기', () => {
    assert.equal(formatDuration(6723), '1시간 52분 3초');
    assert.equal(formatDuration(31), '31초');
  });
});

describe('제미나이 미디어: 웹용 그림', () => {
  test('크기 읽기', () => {
    assert.deepEqual(parseSize('1200x630'), { w: 1200, h: 630 });
    assert.deepEqual(parseSize('512×512'), { w: 512, h: 512 });
    assert.equal(parseSize(''), null);
    assert.throws(() => parseSize('큰 그림'), /가로x세로/);
  });

  test('비율 설명', () => {
    assert.match(aspectHint({ w: 1200, h: 630 }), /가로로 긴/);
    assert.match(aspectHint({ w: 1080, h: 1920 }), /세로로 긴/);
    assert.match(aspectHint({ w: 512, h: 512 }), /정사각형/);
  });

  test('웹 파일 이름은 영문 소문자와 하이픈만', () => {
    assert.equal(webFileName('Hero Main', 1, 'webp'), 'hero-main.webp');
    assert.equal(webFileName('첫 화면', 3, 'png'), 'image-3.png');
    assert.equal(webFileName('og.png', 1, 'jpg'), 'og.jpg');
  });
});

describe('제미나이 미디어: 확인 칸', () => {
  test('영상을 못 봤으면 빨간 줄이 생김', () => {
    const checks = buildChecks({
      kind: 'video',
      models: ['gemini-4-neon-high'],
      expectedModel: 'gemini-4-neon-high',
      data: { how_watched: '못 봄', heard_audio: false },
      fileSec: 30,
    });
    const bad = checks.filter((c) => c.ok === false).map((c) => c.label);
    assert.ok(bad.includes('영상을 어떻게 봤나'));
    assert.ok(bad.includes('소리를 들었나'));
    assert.ok(bad.includes('마지막 장면'));
  });

  test('다른 모델이 답했으면 표시함', () => {
    const [model] = buildChecks({ kind: 'audio', models: ['hydrogen'], expectedModel: 'gemini-4-neon-high', data: {}, fileSec: 10 });
    assert.equal(model.ok, false);
  });

  test('그림: 작은 차이만 있으면 통과, 큰 차이가 있으면 다시 그리기 표시', () => {
    const checks = buildChecks({
      kind: 'image',
      models: ['gemini-4-neon-high', '그림 담당: image-generator', '그림 담당: image-generator (generate_image / Nano Banana)'],
      expectedModel: 'gemini-4-neon-high',
      images: [
        { index: 1, missing: [], smallDiffs: ['하은이 머리끈이 보이지 않음', '코트 여밈선 생략'] },
        { index: 2, missing: ['준이가 장면에 없음'], smallDiffs: [] },
      ],
      missingImages: [],
    });
    const p1 = checks.find((c) => c.label === '장면 1 대조');
    const p2 = checks.find((c) => c.label === '장면 2 대조');
    assert.equal(p1.ok, true);
    assert.match(p1.value, /작은 차이 2개 \(그대로 써도 됨\)/);
    assert.equal(p2.ok, false);
    assert.match(p2.value, /다시 그릴 만한 차이: 준이가 장면에 없음/);
    assert.equal(checks[0].value, 'gemini-4-neon-high, 그림 담당: image-generator (generate_image / Nano Banana)');
  });

  test('HTML은 확인 칸이 결과보다 먼저 나오고 글자를 이스케이프함', () => {
    const html = renderReport({
      kind: 'audio',
      source: '<b>회의.mp3</b>',
      checks: [{ label: '실제로 답한 모델', value: 'gemini-4-neon-high', ok: true }],
      data: { summary: '요약' },
      rawText: '',
      evidence: {},
      createdAt: '오늘',
    });
    assert.ok(html.indexOf('확인 칸') < html.indexOf('한눈에 보기'));
    assert.ok(!html.includes('<b>회의.mp3</b>'));
    assert.ok(html.includes('lang="ko"'));
  });
});

describe('제미나이 미디어: 가짜 agy로 끝까지 실행', () => {
  const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
  const work = mkdtempSync(join(tmpdir(), 'gemini-media-'));
  const runWith = (mode, out, ...a) =>
    spawnSync(process.execPath, [join(ROOT, 'tools/gemini/agy-media.mjs'), ...a, '--out', join(work, out), '--no-open'], {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, AGY_BIN: join(ROOT, 'tests/fixtures/fake-agy.mjs'), FAKE_AGY_MODE: mode, AGY_PAUSE_SEC: '0' },
    });
  const run = (...a) => runWith('', 'out', ...a);

  test('연결 확인', () => {
    const r = run('check');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /gemini-4-neon-high/);
    assert.match(r.stdout, /연결됨/);
  });

  test('영상 분석 HTML의 확인 칸이 모두 통과', { skip: !ffmpeg && 'ffmpeg 없음' }, () => {
    spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=6:size=160x120:rate=10', '-f', 'lavfi', '-i', 'sine=duration=6', '-shortest', join(work, 'clip.mp4')]);
    const r = run('video', 'clip.mp4');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const dir = readdirSync(join(work, 'out')).find((d) => d.endsWith('-video'));
    const html = readFileSync(join(work, 'out', dir, 'report.html'), 'utf8');
    assert.ok(html.includes('장면별 정리'));
    assert.ok(!html.includes('class="row bad"'));
  });

  test('그림 생성 결과가 폴더에 저장됨', () => {
    const r = run('image', '커피잔을 든 바리스타');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const dir = readdirSync(join(work, 'out')).find((d) => d.endsWith('-image'));
    assert.ok(existsSync(join(work, 'out', dir, 'scene-1.png')));
    assert.match(r.stdout, /nano-banana-3/);
  });

  test('agy가 실패하면 연결 안 됨으로 알림', () => {
    const r = runWith('error', 'out-error', 'check');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /quota exceeded/);
    assert.match(r.stdout, /연결 안 됨/);
  });

  test('그림 저장 권한이 조용히 거절되면 실패로 보고함', () => {
    const r = runWith('deny', 'out-deny', 'image', '커피잔');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const dir = readdirSync(join(work, 'out-deny')).find((d) => d.endsWith('-image'));
    const html = readFileSync(join(work, 'out-deny', dir, 'report.html'), 'utf8');
    assert.match(html, /권한 거절/);
  });

  test('그림책: 공통 그림체와 기준 그림을 모든 쪽에 넘기고 쪽 번호를 지킴', () => {
    writeFileSync(join(work, 'ref.png'), 'x');
    writeFileSync(
      join(work, 'book.json'),
      JSON.stringify({ style: '수채화, 노란 우비를 입은 다섯 살 여자아이 하나', refs: ['ref.png'], pages: ['집 앞', '교회 마당', '예배당 안'] }),
    );
    const tooMany = runWith('', 'out-book', 'image', 'book.json', '--max', '2');
    assert.equal(tooMany.status, 1);
    assert.match(tooMany.stderr, /--max 3/);

    const r = runWith('', 'out-book', 'image', 'book.json', '--max', '3');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const dir = join(work, 'out-book', readdirSync(join(work, 'out-book')).find((d) => d.endsWith('-image')));
    for (const n of [1, 2, 3]) assert.ok(existsSync(join(dir, `scene-${n}.png`)));
    const html = readFileSync(join(dir, 'report.html'), 'utf8');
    assert.match(html, /기준 그림: ref.png/);
    assert.match(html, /노란 우비/);

    // 2쪽만 다시 그리면 이전 그림은 이름을 바꿔 남기고, 다른 쪽은 건드리지 않음
    const redo = runWith('', 'out-book', 'image', 'book.json', '--only', '2', '--into', dir);
    assert.equal(redo.status, 0, redo.stdout + redo.stderr);
    const files = readdirSync(dir);
    assert.ok(files.some((f) => /^old-.*scene-2\.png$/.test(f)));
    assert.ok(files.includes('scene-1.png') && files.includes('scene-2.png') && files.includes('scene-3.png'));
    assert.ok(files.includes('report.html'));
    assert.ok(files.some((f) => f.startsWith('report-redraw-')));
  });

  test('기준 그림 파일이 없으면 그리기 전에 멈춤', () => {
    const r = runWith('', 'out-noref', 'image', '장면', '--ref', 'none.png');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /기준 그림이 없습니다/);
  });

  const dims = (file) =>
    spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim();

  test('웹용: 정확한 크기의 webp를 프로젝트 폴더에 저장하고, 있던 파일은 옮겨 둠', { skip: !ffmpeg && 'ffmpeg 없음' }, () => {
    const args = ['image', '따뜻한 첫 화면 그림', '--size', '1200x630', '--save-to', 'public/images', '--name', 'hero'];
    const r = runWith('', 'out-web', ...args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const hero = join(work, 'public/images/hero.webp');
    assert.ok(existsSync(hero));
    assert.equal(dims(hero), '1200,630');
    assert.match(r.stdout, /웹용 파일: public\/images\/hero.webp \(1200×630/);

    const again = runWith('', 'out-web', ...args);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.match(again.stdout, /원래 있던 파일은 .*replaced-.*hero.webp로 옮김/);
    assert.equal(dims(hero), '1200,630');
  });

  test('웹용: 그림마다 이름과 크기를 따로 줄 수 있음', { skip: !ffmpeg && 'ffmpeg 없음' }, () => {
    writeFileSync(
      join(work, 'site.json'),
      JSON.stringify({
        style: '밝은 평면 일러스트',
        pages: [
          { scene: '첫 화면', name: 'hero', size: '1600x900' },
          { scene: '링크 미리보기', name: 'og-image', size: '1200x630' },
          { scene: '축구교실 카드', name: 'card-soccer', size: '600x600' },
        ],
      }),
    );
    const r = runWith('', 'out-site', 'image', 'site.json', '--save-to', 'site-images', '--format', 'jpg');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(dims(join(work, 'site-images/hero.jpg')), '1600,900');
    assert.equal(dims(join(work, 'site-images/og-image.jpg')), '1200,630');
    assert.equal(dims(join(work, 'site-images/card-soccer.jpg')), '600,600');
  });
});
