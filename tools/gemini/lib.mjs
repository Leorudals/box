// 제미나이 미디어 위임: agy 결과 읽기, 길이·용량 계산, 확인 칸 판정 (순수 함수만)

export const DEFAULT_MODEL = 'gemini-4-neon-high';
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 제미나이가 한 번에 받는 최대 크기
export const TARGET_UPLOAD_BYTES = 90 * 1024 * 1024; // 여유를 두고 맞출 크기

// agy --output-format stream-json 한 줄씩을 읽어 모델 이름과 최종 답을 뽑는다.
// 형식이 버전마다 조금 달라도 버티도록 흔한 필드 이름을 모두 살핀다.
export function parseStream(raw) {
  const events = [];
  const models = new Set();
  const deltas = [];
  let result = null;
  let error = null;

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }
    events.push(ev);
    collectModels(ev, models);
    if (ev.type === 'error' || ev.error) error = textOf(ev.error) || textOf(ev.message) || 'agy가 오류를 알렸습니다';
    if (ev.type === 'result' || ev.type === 'final' || ev.type === 'done') {
      const t = textOf(ev.result) || textOf(ev.response) || textOf(ev.text) || textOf(ev.content);
      if (t) result = t;
      if (ev.is_error || ev.subtype === 'error') error = t || error || 'agy가 실패로 끝났습니다';
    } else {
      const t = textOf(ev.delta) || textOf(ev.text) || (ev.role === 'assistant' || ev.type === 'assistant' ? textOf(ev.message) || textOf(ev.content) : '');
      if (t) deltas.push(t);
    }
  }

  return {
    events: events.length,
    models: [...models],
    text: result ?? deltas.join(''),
    error,
  };
}

function collectModels(value, models, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 5) return;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && /^(model|model_name|modelName|served_model|agent_model)$/.test(k) && v.trim()) {
      models.add(v.trim());
    } else if (typeof v === 'object') {
      collectModels(v, models, depth + 1);
    }
  }
}

function textOf(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(textOf).join('');
  if (typeof v === 'object') return textOf(v.text ?? v.content ?? v.message ?? '');
  return '';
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
      const missing = img.missing?.length ? `빠진 것: ${img.missing.join(', ')}` : '빠진 것 없음';
      checks.push({ label: `장면 ${img.index} 대조`, value: missing, ok: img.missing ? img.missing.length === 0 : null });
    }
  }
  return checks;
}

export const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
