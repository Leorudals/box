// 제미나이 미디어 위임: agy 결과 읽기, 길이·용량 계산, 확인 칸 판정 (순수 함수만)

export const DEFAULT_MODEL = 'gemini-4-neon-high';
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 제미나이가 한 번에 받는 최대 크기
export const TARGET_UPLOAD_BYTES = 90 * 1024 * 1024; // 여유를 두고 맞출 크기

// agy --output-format stream-json 기록을 읽는다 (antigravity.google/docs/cli/headless 기준).
//   {"event":"init","init":{"model":"gemini-4-neon-high","permission_mode":"auto",...}}
//   {"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"..."}}
//   {"event":"step_update","step_update":{"step_type":"tool","subagent_info":{"subagents":[{"type_name":"..."}]}}}
//   {"event":"result","result":{"status":"SUCCESS","response":"...","structured_output":{...},"error":"..."}}
// --model을 준 무인 실행은 다른 모델로 몰래 바꾸지 않고 실패하므로, SUCCESS면 init.model이 실제로 답한 모델이다.
export function parseStream(raw) {
  const models = new Set();
  const subagents = new Set();
  const deltas = [];
  const toolErrors = [];
  let events = 0;
  let result = null;

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }
    events++;
    const type = ev.event ?? ev.type;
    if (type === 'init') {
      const m = ev.init?.model ?? ev.model;
      if (m) models.add(m);
    } else if (type === 'step_update') {
      const st = ev.step_update ?? {};
      if (st.step_type === 'agent_response' && st.text_delta) deltas.push(st.text_delta);
      for (const sa of st.subagent_info?.subagents ?? []) if (sa.type_name) subagents.add(sa.type_name);
      if (st.tool_info?.error) toolErrors.push(`${st.tool_name ?? st.tool_info.name}: ${st.tool_info.error.message ?? st.tool_info.error.type}`);
    } else if (type === 'result') {
      result = ev.result ?? {};
    }
  }

  const status = result?.status ?? (events ? 'RUNNING' : 'NO_OUTPUT');
  return {
    events,
    status,
    models: [...models],
    subagents: [...subagents],
    text: result?.response || deltas.join(''),
    structured: result?.structured_output ?? null,
    error: status === 'SUCCESS' ? null : result?.error || (result ? `agy가 ${status} 상태로 끝났습니다` : 'agy가 끝 결과를 보내지 않았습니다'),
    toolErrors,
  };
}

// 무인 실행에서 승인을 못 받은 도구는 조용히 거절되고 종료 코드는 0이다. stderr 안내문으로 찾아낸다.
export function permissionNotices(stderr) {
  return String(stderr ?? '')
    .split('\n')
    .filter((l) => /soft-denied|permission|denied|requires approval|승인|권한/i.test(l))
    .map((l) => l.trim())
    .filter(Boolean);
}

// 제미나이 답에서 JSON 객체를 꺼낸다. 코드 울타리(```json)나 앞뒤 설명이 붙어 있어도 된다.
export function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fenced?.[1], text];
  for (const c of candidates) {
    if (!c) continue;
    const start = c.indexOf('{');
    const end = c.lastIndexOf('}');
    if (start < 0 || end <= start) continue;
    try {
      return JSON.parse(c.slice(start, end + 1));
    } catch {
      /* 다음 후보 */
    }
  }
  return null;
}

// 100MB가 넘는 음성은 자르지 않고 음질만 낮춘 사본을 만든다. 그때 쓸 비트레이트(kbps).
export function audioBitrateFor(durationSec, target = TARGET_UPLOAD_BYTES) {
  if (!durationSec || durationSec <= 0) return 32;
  const kbps = Math.floor((target * 8) / durationSec / 1000);
  // 말소리는 16kbps 모노면 충분히 알아듣는다. 그 아래로는 내리지 않는다.
  return Math.max(16, Math.min(64, kbps));
}

export function formatDuration(sec) {
  if (sec == null || Number.isNaN(sec)) return '알 수 없음';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}시간 ${m}분 ${r}초` : m ? `${m}분 ${r}초` : `${r}초`;
}

// "1:52:03", "112분", "30초", "1시간 52분" 같은 말을 초로 바꾼다.
export function parseSpokenDuration(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  const clock = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  if (clock) {
    const [a, b, c] = clock.slice(1).map((x) => (x == null ? null : Number(x)));
    return c == null ? a * 60 + b : a * 3600 + b * 60 + c;
  }
  let total = 0;
  let found = false;
  for (const [re, mul] of [[/(\d+(?:\.\d+)?)\s*(?:시간|h)/, 3600], [/(\d+(?:\.\d+)?)\s*(?:분|m(?!s))/, 60], [/(\d+(?:\.\d+)?)\s*(?:초|s)/, 1]]) {
    const m = s.match(re);
    if (m) {
      total += Number(m[1]) * mul;
      found = true;
    }
  }
  return found ? total : null;
}

// 파일 길이와 제미나이가 말한 길이가 비슷한지 (10% 또는 5초 이내)
export function durationsAgree(fileSec, saidSec) {
  if (fileSec == null || saidSec == null) return null;
  return Math.abs(fileSec - saidSec) <= Math.max(5, fileSec * 0.1);
}

export function isUrl(s) {
  return /^https?:\/\//i.test(s);
}

// 확인 칸의 각 줄. ok: true(통과) / false(문제) / null(판단 불가)
export function buildChecks({ kind, models, expectedModel, data, fileSec, unreadable, images, missingImages }) {
  const checks = [];
  // "image-generator"와 "image-generator (Nano Banana)"처럼 겹치는 이름은 긴 쪽만 남긴다.
  models = models.filter((m) => !models.some((o) => o !== m && o.startsWith(m)));
  const neon = models.some((m) => m.toLowerCase().includes(expectedModel.toLowerCase().replace(/-high$|-low$/, '')));
  checks.push({
    label: '실제로 답한 모델',
    value: models.length ? models.join(', ') : '기록에서 모델 이름을 찾지 못함',
    ok: models.length ? neon : null,
  });

  if (kind === 'video') {
    const how = data?.how_watched ?? '알 수 없음';
    checks.push({ label: '영상을 어떻게 봤나', value: how, ok: how === '파일 통째로' ? true : how === '못 봄' ? false : null });
    checks.push({ label: '소리를 들었나', value: data?.heard_audio ? '들었다' : '못 들었다', ok: Boolean(data?.heard_audio) });
  }
  if (kind === 'video' || kind === 'audio') {
    const said = parseSpokenDuration(data?.duration_said);
    const agree = durationsAgree(fileSec, said);
    checks.push({
      label: '길이',
      value: `파일 ${formatDuration(fileSec)} / 제미나이가 말한 길이 ${said == null ? '말하지 않음' : formatDuration(said)}`,
      ok: agree,
    });
    checks.push({
      label: kind === 'video' ? '마지막 장면' : '마지막 1분',
      value: data?.last_part || '적혀 있지 않음',
      ok: Boolean(data?.last_part),
    });
    checks.push({
      label: '끝까지 읽었나',
      value: unreadable || data?.unread_note ? `못 읽은 부분 있음: ${unreadable || data.unread_note}` : '끝까지 읽음',
      ok: !(unreadable || data?.unread_note),
    });
  }
  if (kind === 'image') {
    checks.push({
      label: '그림',
      value: `${images.length}장 받음${missingImages.length ? `, 실패 ${missingImages.length}장` : ''}`,
      ok: missingImages.length === 0 && images.length > 0,
    });
    for (const img of images) {
      // 큰 차이만 ✘(다시 그리기 권장). 작은 차이는 ✔ 옆에 적어 두고 사람이 눈으로 판단한다.
      const big = img.missing?.length ? `다시 그릴 만한 차이: ${img.missing.join(', ')}` : '큰 차이 없음';
      const small = img.smallDiffs?.length ? ` · 작은 차이 ${img.smallDiffs.length}개 (그대로 써도 됨): ${img.smallDiffs.join(', ')}` : '';
      checks.push({ label: `장면 ${img.index} 대조`, value: big + small, ok: img.missing ? img.missing.length === 0 : null });
    }
  }
  return checks;
}

export const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// "1200x630" → { w: 1200, h: 630 }
export function parseSize(text) {
  if (!text) return null;
  const m = String(text).trim().match(/^(\d{2,5})\s*[x×*]\s*(\d{2,5})$/i);
  if (!m) throw new Error(`크기는 1200x630처럼 가로x세로로 적어 주세요: ${text}`);
  return { w: Number(m[1]), h: Number(m[2]) };
}

// 그림을 그릴 때 알려 줄 비율 설명
export function aspectHint({ w, h }) {
  const r = w / h;
  const shape = r > 1.05 ? '가로로 긴' : r < 0.95 ? '세로로 긴' : '정사각형';
  return `가로 ${w}, 세로 ${h} (${shape} 그림, 약 ${r >= 1 ? `${r.toFixed(2)}:1` : `1:${(1 / r).toFixed(2)}`})`;
}

// 웹에 쓸 파일 이름: 영문 소문자·숫자·하이픈만 남긴다. 한글뿐이면 image-<번호>.
export function webFileName(name, index, format) {
  const slug = String(name ?? '')
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || `image-${index}`}.${format}`;
}

export const WEB_FORMATS = ['webp', 'png', 'jpg'];
export const HEAVY_KB = 400; // 이보다 크면 페이지가 느려질 수 있어 확인 칸에 표시
