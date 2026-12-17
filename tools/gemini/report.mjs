// 결과 HTML 한 장: 맨 위 확인 칸, 그 아래 결과, 맨 아래 근거 기록
import { escapeHtml as e, formatDuration } from './lib.mjs';

const KIND_TITLE = { video: '영상 분석', audio: '음성 요약', image: '이미지 생성', check: '연결 확인' };

export function renderReport({ kind, source, checks, data, rawText, images = [], evidence, createdAt }) {
  const title = `${KIND_TITLE[kind] ?? kind} 결과`;
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)} - ${e(source)}</title>
<style>
  :root { --ink:#1d1d1f; --muted:#6b6b70; --line:#e3e3e8; --ok:#1a7f37; --bad:#c0362c; --unk:#9a6700; --bg:#fafafa; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.65 -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif; }
  main { max-width: 880px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 26px; margin: 0 0 4px; }
  h2 { font-size: 19px; margin: 36px 0 12px; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
  .meta { color: var(--muted); font-size: 14px; word-break: break-all; }
  .checks { background:#fff; border:1px solid var(--line); border-radius:12px; padding: 8px 18px; margin-top: 20px; }
  .checks h2 { border:0; margin: 10px 0 4px; }
  .row { display:grid; grid-template-columns: 28px 150px 1fr; gap: 8px; padding: 9px 0; border-top: 1px solid var(--line); }
  .row:first-of-type { border-top: 0; }
  .mark { font-weight: 700; }
  .ok .mark { color: var(--ok); } .bad .mark { color: var(--bad); } .unk .mark { color: var(--unk); }
  .bad { background: #fff5f4; }
  .summary { background:#fff; border-left: 4px solid #4285f4; padding: 12px 16px; border-radius: 6px; }
  ul { padding-left: 22px; }
  table { width:100%; border-collapse: collapse; background:#fff; font-size: 15px; }
  th, td { border:1px solid var(--line); padding: 8px 10px; vertical-align: top; text-align:left; }
  th { background:#f2f2f5; white-space: nowrap; }
  td.time { white-space: nowrap; font-variant-numeric: tabular-nums; }
  figure { margin: 0 0 24px; background:#fff; border:1px solid var(--line); border-radius: 10px; padding: 12px; }
  figure img { width: 100%; border-radius: 6px; display:block; }
  figcaption { font-size: 14px; color: var(--muted); margin-top: 8px; }
  pre { white-space: pre-wrap; background:#fff; border:1px solid var(--line); border-radius: 8px; padding: 12px; font-size: 13px; }
  details { margin-top: 12px; }
</style>
</head>
<body>
<main>
<h1>${e(title)}</h1>
<div class="meta">대상: ${e(source)} · 만든 때: ${e(createdAt)}</div>

<section class="checks">
<h2>확인 칸</h2>
${checks
  .map((c) => {
    const cls = c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'unk';
    const mark = c.ok === true ? '✔' : c.ok === false ? '✘' : '?';
    return `<div class="row ${cls}"><span class="mark">${mark}</span><strong>${e(c.label)}</strong><span>${e(c.value)}</span></div>`;
  })
  .join('\n')}
</section>

${body(kind, data, rawText, images)}

<h2>근거 기록</h2>
<p class="meta">agy가 실제로 돌려준 기록 원본입니다. 확인 칸의 판단은 이 기록에서 나왔습니다.</p>
<ul class="meta">
${Object.entries(evidence)
  .map(([k, v]) => `<li>${e(k)}: ${e(v)}</li>`)
  .join('\n')}
</ul>
</main>
</body>
</html>
`;
}

function body(kind, data, rawText, images) {
  if (kind === 'image') {
    return `<h2>그림</h2>
${images
  .map((img) =>
    img.file
      ? `<figure><img src="${e(img.file)}" alt="장면 ${img.index}"><figcaption>장면 ${img.index}. ${e(img.prompt)}${
          img.web && !img.web.error ? `<br>웹용 파일: ${e(img.web.path)} (${img.web.width}×${img.web.height}, ${img.web.kb}KB)` : ''
        }</figcaption></figure>`
      : `<figure><figcaption>장면 ${img.index}: 생성 실패 (${e(img.error)}). ${e(img.prompt)}</figcaption></figure>`,
  )
  .join('\n')}`;
  }
  if (!data) {
    return `<h2>제미나이 답 (정리 형식으로 받지 못해 원문 그대로)</h2><pre>${e(rawText)}</pre>`;
  }
  const parts = [];
  if (data.summary) parts.push(`<h2>한눈에 보기</h2><div class="summary">${para(data.summary)}</div>`);
  if (data.key_points?.length) parts.push(`<h2>핵심 내용</h2><ul>${data.key_points.map((p) => `<li>${e(p)}</li>`).join('')}</ul>`);
  if (kind === 'video' && data.scenes?.length) {
    parts.push(`<h2>장면별 정리</h2>
<table><thead><tr><th>시간</th><th>보인 것</th><th>말·자막</th><th>배경음악</th><th>효과음</th></tr></thead><tbody>
${data.scenes
  .map((s) => `<tr><td class="time">${e(s.time)}</td><td>${e(s.seen)}</td><td>${e(s.said)}</td><td>${e(s.music)}</td><td>${e(s.sfx)}</td></tr>`)
  .join('\n')}
</tbody></table>`);
  }
  if (kind === 'audio' && data.sections?.length) {
    parts.push(`<h2>구간별 요약</h2>
<table><thead><tr><th>구간</th><th>내용</th></tr></thead><tbody>
${data.sections.map((s) => `<tr><td class="time">${e(s.time)}</td><td>${e(s.summary)}</td></tr>`).join('\n')}
</tbody></table>`);
  }
  parts.push(`<details><summary>제미나이 답 원문</summary><pre>${e(rawText)}</pre></details>`);
  return parts.join('\n\n');
}

const para = (t) => String(t).split(/\n{2,}/).map((p) => `<p>${e(p)}</p>`).join('');

export { formatDuration };
