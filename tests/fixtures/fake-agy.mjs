#!/usr/bin/env node
// 시험용 가짜 agy: 공식 문서(antigravity.google/docs/cli/headless)의 stream-json 모양 그대로 내보낸다.
// FAKE_AGY_MODE=deny 이면 그림 저장이 권한 없이 조용히 거절된 상황, =error 이면 실패 상황을 흉내 낸다.
import { writeFileSync } from 'node:fs';
const argv = process.argv;
const val = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const prompt = val('-p') ?? '';
const model = val('--model');
const mode = process.env.FAKE_AGY_MODE;
const cid = 'c3b66b04-0000-0000-0000-000000000000';
const say = (o) => console.log(JSON.stringify(o));
const result = (extra) => say({ event: 'result', result: { conversation_id: cid, num_turns: 1, duration_seconds: 1, ...extra } });

say({ event: 'init', conversation_id: cid, init: { cwd: process.cwd(), tools: ['run_command', 'write_to_file'], permission_mode: 'auto', ...(model && { model }) } });
say({ event: 'step_update', step_update: { conversation_id: cid, step_index: 0, state: 'DONE', step_type: 'user_input' } });

if (mode === 'error') {
  result({ status: 'ERROR', response: '', error: 'quota exceeded' });
  process.exit(1);
}

const answer = (text, structured) => {
  for (const chunk of [text.slice(0, 5), text.slice(5)])
    say({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: chunk } });
  result({ status: 'SUCCESS', response: text, ...(structured && { structured_output: structured }) });
};

if (prompt.includes('연결 확인')) {
  answer('연결 확인\n');
} else if (prompt.includes('그림 한 장으로')) {
  const file = prompt.match(/ (\S+scene-\d+\.png) 파일로/)[1];
  say({ event: 'step_update', step_update: { conversation_id: cid, step_index: 3, state: 'DONE', step_type: 'tool', subagent_info: { subagents: [{ type_name: 'nano-banana-3', role: 'image' }] } } });
  if (mode === 'deny') {
    process.stderr.write('notice: write_to_file was soft-denied in headless mode; add write_file(...) to permissions.allow\n');
    answer('그림을 저장하지 못했습니다.');
  } else {
    // 1x1 PNG
    writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
    const s = { saved_file: file, image_agent: 'nano-banana-3', missing: [], small_diffs: [] };
    answer(JSON.stringify(s), s);
  }
} else {
  const isVideo = prompt.startsWith('다음 영상');
  const s = isVideo
    ? { how_watched: '파일 통째로', heard_audio: true, duration_said: '0:06', summary: '시험 영상입니다.', key_points: ['짧다'],
        scenes: [{ time: '0:00-0:06', seen: '색 막대', said: '없음', music: '삐 소리', sfx: '없음' }], last_part: '색 막대가 계속 나옴', unread_note: '' }
    : { duration_said: '0:06', summary: '시험 음성입니다.', key_points: ['삐 소리'], sections: [{ time: '0:00-0:06', summary: '삐 소리' }], last_part: '삐 소리', unread_note: '' };
  if (!val('--json-schema')) throw new Error('--json-schema가 없습니다');
  answer(JSON.stringify(s), s);
}
