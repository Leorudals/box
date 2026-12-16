#!/usr/bin/env node
// 시험용 가짜 agy: 진짜 agy처럼 stream-json 줄을 내보낸다.
import { writeFileSync, copyFileSync } from 'node:fs';
const prompt = process.argv[process.argv.indexOf('-p') + 1] ?? '';
const model = process.argv[process.argv.indexOf('--model') + 1] ?? 'unknown';
const say = (o) => console.log(JSON.stringify(o));
say({ type: 'init', model });
if (prompt.includes('연결 확인')) {
  say({ type: 'result', result: '연결 확인' });
} else if (prompt.includes('그림 한 장으로')) {
  const file = prompt.match(/ (\S+scene-\d+\.png) 파일로/)[1];
  // 1x1 PNG
  writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
  say({ type: 'assistant', message: { model: 'nano-banana-3', content: '' } });
  say({ type: 'result', result: JSON.stringify({ saved_file: file, image_agent: 'nano-banana-3', missing: [] }) });
} else {
  const isVideo = prompt.startsWith('다음 영상');
  const body = isVideo
    ? { how_watched: '파일 통째로', heard_audio: true, duration_said: '0:06', summary: '시험 영상입니다.', key_points: ['짧다'],
        scenes: [{ time: '0:00-0:06', seen: '색 막대', said: '없음', music: '삐 소리', sfx: '없음' }], last_part: '색 막대가 계속 나옴', unread_note: '' }
    : { duration_said: '0:06', summary: '시험 음성입니다.', key_points: ['삐 소리'], sections: [{ time: '0:00-0:06', summary: '삐 소리' }], last_part: '삐 소리', unread_note: '' };
  say({ type: 'assistant', delta: '```json\n' });
  say({ type: 'assistant', delta: JSON.stringify(body) });
  say({ type: 'assistant', delta: '\n```' });
}
