import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  parseStream,
  extractJson,
  audioBitrateFor,
  parseSpokenDuration,
  durationsAgree,
  buildChecks,
  formatDuration,
} from '../tools/gemini/lib.mjs';
import { renderReport } from '../tools/gemini/report.mjs';
import { ROOT } from '../tools/lib/paths.mjs';

describe('제미나이 미디어: 기록 읽기', () => {
  test('stream-json에서 모델 이름과 최종 답을 뽑음', () => {
    const raw = [
      '{"type":"init","model":"gemini-4-neon-high"}',
      '잡음 줄',
      '{"type":"assistant","delta":"연결 "}',
      '{"type":"result","result":"연결 확인"}',
    ].join('\n');
    const p = parseStream(raw);
    assert.deepEqual(p.models, ['gemini-4-neon-high']);
    assert.equal(p.text, '연결 확인');
    assert.equal(p.error, null);
  });

  test('result가 없으면 조각을 이어 붙임', () => {
    const p = parseStream('{"type":"assistant","delta":"가"}\n{"type":"assistant","delta":"나"}');
    assert.equal(p.text, '가나');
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
  const run = (...a) =>
    spawnSync(process.execPath, [join(ROOT, 'tools/gemini/agy-media.mjs'), ...a, '--out', join(work, 'out'), '--no-open'], {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, AGY_BIN: join(ROOT, 'tests/fixtures/fake-agy.mjs') },
    });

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
});
