// 업종 설정 파일 + 상담 답변 → 맞춤 추천과 단계별 지시문.
// 웹앱(1단계부터)과 이 저장소의 도구·시험이 같은 코드를 씁니다.
// AI를 부르지 않고 규칙만으로 계산하므로, 같은 답변이면 결과가 항상 같습니다.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';

export const KINDS = ['databases', 'calendar_tags', 'briefing'];
const QUESTION_TYPES = ['text', 'choice', 'multi', 'yes_no'];

// ---------- 불러오기 ----------

export function loadIndustry(dir) {
  const config = YAML.parse(readFileSync(join(dir, 'industry.yaml'), 'utf8'));
  config.dir = dir;
  config.templateTexts = {};
  for (const [ai, steps] of Object.entries(config.templates ?? {})) {
    config.templateTexts[ai] = steps.map((s) => ({
      file: s.file,
      title: s.title,
      text: readFileSync(join(dir, 'templates', ai, s.file), 'utf8'),
    }));
  }
  return config;
}

export function loadSample(file) {
  return YAML.parse(readFileSync(file, 'utf8'));
}

// ---------- 답변 ----------

export const optionLabel = (o) => (typeof o === 'string' ? o : o.label);

function isEmpty(v) {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

// 답변을 질문 형식에 맞게 정리하고, 빠진 필수 답변을 찾습니다.
// 없는 질문이나 없는 선택지를 답하면 오류를 냅니다.
export function normalizeAnswers(config, raw = {}) {
  const byId = Object.fromEntries(config.questions.map((q) => [q.id, q]));
  for (const key of Object.keys(raw)) {
    if (!byId[key]) throw new Error(`없는 질문에 대한 답변: ${key}`);
  }
  const answers = {};
  const missing = [];
  for (const q of config.questions) {
    let v = raw[q.id] ?? q.default;
    const labels = (q.options ?? []).map(optionLabel);
    if (q.type === 'multi') {
      v = isEmpty(v) ? [] : Array.isArray(v) ? [...v] : [v];
      const locked = q.locked ?? [];
      v = [...locked, ...v.filter((x) => !locked.includes(x))];
      for (const x of v) {
        if (!labels.includes(x)) throw new Error(`${q.id}: 없는 선택지 "${x}"`);
      }
      if (q.max && v.length > q.max) throw new Error(`${q.id}: ${q.max}개까지 고를 수 있습니다`);
    } else if (q.type === 'choice' && !isEmpty(v) && !labels.includes(v)) {
      throw new Error(`${q.id}: 없는 선택지 "${v}"`);
    } else if (q.type === 'yes_no' && !isEmpty(v) && typeof v !== 'boolean') {
      throw new Error(`${q.id}: 예/아니오(true/false)로 답해야 합니다`);
    }
    if (q.required && isEmpty(v)) missing.push(q.id);
    answers[q.id] = isEmpty(v) ? (q.type === 'multi' ? [] : q.type === 'yes_no' ? false : '') : v;
  }
  return { answers, missing };
}

// ---------- 조건 ----------

export function matches(cond, answers) {
  if (!cond) return true;
  if (cond.all) return cond.all.every((c) => matches(c, answers));
  if (cond.any) return cond.any.some((c) => matches(c, answers));
  return Object.entries(cond).every(([key, exp]) => {
    const v = answers[key];
    if (exp !== null && typeof exp === 'object' && !Array.isArray(exp)) {
      if ('includes' in exp) return Array.isArray(v) ? v.includes(exp.includes) : v === exp.includes;
      if ('in' in exp) return exp.in.includes(v);
      if ('not' in exp) return v !== exp.not;
      throw new Error(`알 수 없는 조건 형식: ${key}: ${JSON.stringify(exp)}`);
    }
    return v === exp;
  });
}

// 조건에 쓰인 질문 id와 값을 모두 꺼냅니다 (설정 검사용).
function conditionTerms(cond, out = []) {
  if (!cond) return out;
  if (cond.all || cond.any) {
    for (const c of cond.all ?? cond.any) conditionTerms(c, out);
    return out;
  }
  for (const [key, exp] of Object.entries(cond)) {
    if (exp !== null && typeof exp === 'object' && !Array.isArray(exp)) {
      const value = exp.includes ?? exp.not ?? exp.in;
      for (const x of [].concat(value)) out.push([key, x]);
    } else out.push([key, exp]);
  }
  return out;
}

// ---------- 추천 계산 ----------

const toField = (f) => (typeof f === 'string' ? { name: f } : { ...f });

function insertOption(options, value, before) {
  if (options.includes(value)) return options;
  const i = before ? options.indexOf(before) : -1;
  return i < 0 ? [...options, value] : [...options.slice(0, i), value, ...options.slice(i)];
}

export function splitList(text) {
  return String(text ?? '')
    .split(/[,，、\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// 답변과 규칙으로 켜고 끈 데이터베이스·말머리·브리핑 항목을 계산합니다.
// adjustments는 고객이 추천 화면에서 직접 켜고 끈 것입니다.
export function buildSetup(config, rawAnswers = {}, adjustments = {}) {
  const { answers, missing } = normalizeAnswers(config, rawAnswers);
  const items = {};
  for (const kind of KINDS) {
    items[kind] = structuredClone(config[kind] ?? []).map((it) => ({
      ...it,
      enabled: it.enabled !== false,
      ...(kind === 'databases' ? { fields: it.fields.map(toField) } : {}),
    }));
  }
  const find = (ref) => {
    const [kind, id] = ref.split('.');
    const it = items[kind]?.find((x) => x.id === id);
    if (!it) throw new Error(`없는 항목: ${ref}`);
    return it;
  };
  const fieldOf = (dbId, name) => {
    const f = find(`databases.${dbId}`).fields.find((x) => x.name === name);
    if (!f) throw new Error(`없는 칸: ${dbId}.${name}`);
    return f;
  };

  const guides = [];
  const flags = {};
  for (const rule of config.rules ?? []) {
    if (!matches(rule.when, answers)) continue;
    for (const action of rule.then) {
      const [[op, arg]] = Object.entries(action);
      switch (op) {
        case 'enable':
          find(arg).enabled = true;
          break;
        case 'disable':
          find(arg).enabled = false;
          break;
        case 'add_option': {
          const f = fieldOf(arg.db, arg.field);
          f.options = insertOption(f.options ?? [], arg.value, arg.before);
          break;
        }
        case 'add_field':
          find(`databases.${arg.db}`).fields.push(toField(arg.field));
          break;
        case 'guide':
          if (!guides.includes(arg)) guides.push(arg);
          break;
        case 'flag':
          flags[arg] = true;
          break;
        default:
          throw new Error(`알 수 없는 규칙 동작: ${op}`);
      }
    }
  }

  // 고객이 직접 고친 것
  for (const ref of adjustments.enable ?? []) find(ref).enabled = true;
  for (const ref of adjustments.disable ?? []) {
    const it = find(ref);
    if (it.required) throw new Error(`끌 수 없는 항목입니다: ${ref}`);
    it.enabled = false;
  }
  for (const [dbId, names] of Object.entries(adjustments.remove_fields ?? {})) {
    const db = find(`databases.${dbId}`);
    for (const name of names) {
      const f = fieldOf(dbId, name);
      if (f.required) throw new Error(`뺄 수 없는 칸입니다: ${dbId}.${name}`);
      db.fields = db.fields.filter((x) => x !== f);
    }
  }
  for (const [dbId, names] of Object.entries(adjustments.add_fields ?? {})) {
    const db = find(`databases.${dbId}`);
    for (const name of names) {
      if (!db.fields.some((x) => x.name === name)) db.fields.push({ name });
    }
  }

  // 꺼진 데이터베이스로 이어지는 연결 칸은 뺍니다.
  const enabledDbs = new Set(items.databases.filter((d) => d.enabled).map((d) => d.id));
  for (const db of items.databases) {
    db.fields = db.fields.filter((f) => !f.relation || enabledDbs.has(f.relation));
  }

  return { answers, missing, items, guides, flags };
}

// ---------- 한국어 조사 ----------

export function hasBatchim(text) {
  const ch = String(text).trim().slice(-1);
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
  if (/[0-9]/.test(ch)) return '013678'.includes(ch); // 영 일 삼 육 칠 팔
  return false;
}

// "{{값|이/가}}"처럼 쓰면 받침에 따라 앞(받침 있음) 또는 뒤(받침 없음)를 붙입니다.
function attachJosa(value, filter) {
  const [withBatchim, withoutBatchim] = filter.split('/');
  if (withoutBatchim === undefined) throw new Error(`조사 형식은 "이/가"처럼 써야 합니다: ${filter}`);
  return value + (hasBatchim(value) ? withBatchim : withoutBatchim);
}

// ---------- 틀 채우기 ----------

const IF_RE = /\{\{#if (!?)([\w.]+)\}\}\n?([\s\S]*?)(?:\{\{else\}\}\n?([\s\S]*?))?\{\{\/if\}\}\n?/;
const VAR_RE = /\{\{\s*([\w.]+)(?:\|([^}]+))?\s*\}\}/g;

function lookup(ctx, path) {
  let v = ctx;
  for (const part of path.split('.')) {
    if (v === null || typeof v !== 'object' || !(part in v)) {
      throw new Error(`정의되지 않은 값: {{${path}}}`);
    }
    v = v[part];
  }
  return v;
}

const truthy = (v) => !(v === false || v === null || v === undefined || v === '' || v === 0 || (Array.isArray(v) && v.length === 0));

function format(v) {
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? '예' : '아니오';
  return String(v);
}

// {{값}}, {{값|이/가}}, {{#if 값}}...{{else}}...{{/if}}, {{#if !값}}...{{/if}}
// {{#if}}는 겹쳐 쓸 수 없습니다. 정의되지 않은 값을 쓰면 오류를 냅니다.
export function renderTemplate(text, ctx) {
  let out = text;
  let m;
  while ((m = IF_RE.exec(out))) {
    if (/\{\{#if /.test(m[3]) || /\{\{#if /.test(m[4] ?? '')) {
      throw new Error('{{#if}} 안에 {{#if}}를 겹쳐 쓸 수 없습니다');
    }
    const value = truthy(lookup(ctx, m[2]));
    const keep = m[1] ? !value : value;
    out = out.slice(0, m.index) + (keep ? m[3] : m[4] ?? '') + out.slice(m.index + m[0].length);
  }
  if (/\{\{(#if|else|\/if)/.test(out)) throw new Error('짝이 맞지 않는 {{#if}}가 있습니다');
  out = out.replace(VAR_RE, (_, key, filter) => {
    const v = format(lookup(ctx, key));
    return filter ? attachJosa(v, filter.trim()) : v;
  });
  const leftover = out.match(/\{\{[^}]*\}\}/);
  if (leftover) throw new Error(`정의되지 않은 값: ${leftover[0]} (이름은 영문·숫자·_만 씁니다)`);
  return out.replace(/\n{3,}/g, '\n\n');
}

// ---------- 지시문 ----------

function fieldLabel(f, answers, dbNames) {
  if (f.relation) return `${f.name}(${attachJosa(dbNames[f.relation], '과/와')} 연결)`;
  let options = f.options ?? [];
  if (f.options_from) {
    const list = splitList(answers[f.options_from]);
    if (list.length) options = list;
  }
  return options.length ? `${f.name}(${options.join('/')})` : f.name;
}

export function buildContext(config, setup) {
  const { answers, items, flags } = setup;
  const dbNames = Object.fromEntries(items.databases.map((d) => [d.id, d.name]));
  const ctx = { ...answers, ...flags, db: dbNames };
  for (const flag of config.flags ?? []) if (!(flag in ctx)) ctx[flag] = false;

  // 선택지에 딸린 값 (예: 연락 방식 → 공지문 문구)
  for (const q of config.questions) {
    for (const o of q.options ?? []) {
      if (typeof o !== 'object' || !o.vars) continue;
      for (const key of Object.keys(o.vars)) if (!(key in ctx)) ctx[key] = '';
      const chosen = Array.isArray(answers[q.id]) ? answers[q.id].includes(o.label) : answers[q.id] === o.label;
      if (chosen) Object.assign(ctx, o.vars);
    }
  }

  const on = (x) => x.enabled;
  const dbs = items.databases.filter(on);
  ctx.database_count = dbs.length;
  ctx.databases_block = dbs
    .map((d) => `- ${d.name}: ${d.fields.map((f) => fieldLabel(f, answers, dbNames)).join(', ')}`)
    .join('\n');
  ctx.tags_block = items.calendar_tags
    .filter(on)
    .map((t) => `- ${t.tag} → ${renderTemplate(t.action, ctx)}`)
    .join('\n');
  ctx.briefing_block = items.briefing
    .filter(on)
    .map((b) => `- ${renderTemplate(b.text, ctx)}`)
    .join('\n');
  if (config.mini_app) {
    const names = items.databases.find((d) => d.id === config.mini_app.db).fields.map((f) => f.name);
    ctx.capture_fields = config.mini_app.capture.filter((n) => names.includes(n));
  }
  return ctx;
}

export function renderPrompt(config, rawAnswers = {}, { ai = 'pickle', adjustments = {} } = {}) {
  const templates = config.templateTexts[ai];
  if (!templates) throw new Error(`${config.id}: ${ai}용 지시문 틀이 없습니다`);
  const setup = buildSetup(config, rawAnswers, adjustments);
  const ctx = buildContext(config, setup);
  const steps = templates.map((t, i) => ({
    number: i + 1,
    title: t.title,
    text: renderTemplate(t.text, ctx).trim(),
  }));
  const guides = setup.guides.map((id) => ({ id, ...config.guides[id] }));
  return { industry: config.id, version: config.version, ai, missing: setup.missing, guides, steps, setup };
}

export function toMarkdown(config, result, description = '') {
  const lines = [
    `# ${config.name} · ${result.ai} 지시문 v${result.version}`,
    '',
    '> 자동으로 만든 파일입니다. 직접 고치지 말고, 설정 파일이나 답변을 고친 뒤 `npm run update-expected`로 다시 만드세요.',
    '',
  ];
  if (description) lines.push(`답변 묶음: ${description}`, '');
  if (result.missing.length) {
    const texts = result.missing.map((id) => config.questions.find((q) => q.id === id).text);
    lines.push('## 빠진 필수 답변', '', ...texts.map((t) => `- ${t}`), '');
  }
  if (result.guides.length) {
    lines.push('## 먼저 할 일', '', ...result.guides.map((g) => `- **${g.title}:** ${g.body.trim()}`), '');
  }
  for (const s of result.steps) {
    lines.push(`## ${s.number}단계 · ${s.title}`, '', '```text', s.text, '```', '');
  }
  return lines.join('\n');
}

// ---------- 무료 진단 ----------

export function diagnose(config, rawAnswers = {}) {
  const d = config.diagnosis;
  if (!d) throw new Error(`${config.id}: 무료 진단 설정이 없습니다`);
  const partial = Object.fromEntries(d.questions.filter((id) => id in rawAnswers).map((id) => [id, rawAnswers[id]]));
  const setup = buildSetup(config, partial);
  const rec = d.recommendations.find((r) => matches(r.when, setup.answers)) ?? d.default;
  return {
    missing: d.questions.filter((id) => setup.missing.includes(id)),
    databases: setup.items.databases.filter((x) => x.enabled).map((x) => x.name),
    sample_tags: setup.items.calendar_tags.filter((x) => x.enabled).slice(0, d.sample_tag_count ?? 2).map((t) => t.tag),
    product: rec.product,
    reason: rec.reason.trim(),
  };
}

// ---------- 설정 검사 ----------

// 질문 하나에 대해 만들 수 있는 답변 두 벌 (모두 켠 쪽, 모두 끈 쪽).
function syntheticAnswers(config) {
  const full = {};
  const lean = {};
  for (const q of config.questions) {
    const labels = (q.options ?? []).map(optionLabel);
    if (q.type === 'text') {
      full[q.id] = q.example ?? `${q.id}`;
      lean[q.id] = q.example ?? `${q.id}`;
    } else if (q.type === 'choice') {
      full[q.id] = labels[0];
      lean[q.id] = labels.at(-1);
    } else if (q.type === 'multi') {
      full[q.id] = labels.slice(0, q.max ?? labels.length);
      lean[q.id] = q.locked?.length ? [] : labels.slice(0, 1);
    } else if (q.type === 'yes_no') {
      full[q.id] = true;
      lean[q.id] = false;
    }
  }
  return [full, lean];
}

export function validateIndustry(config) {
  const errors = [];
  const err = (msg) => errors.push(`${config.id ?? '(id 없음)'}: ${msg}`);

  for (const key of ['id', 'name', 'version', 'status', 'questions', 'databases', 'templates']) {
    if (config[key] === undefined) err(`${key}가 없습니다`);
  }
  if (errors.length) return errors;
  if (!/^\d+\.\d+\.\d+$/.test(config.version)) err(`version은 1.2.3 형식이어야 합니다: ${config.version}`);
  if (!['internal', 'draft', 'beta', 'live'].includes(config.status)) err(`알 수 없는 status: ${config.status}`);

  // 질문
  const qById = {};
  for (const q of config.questions) {
    if (qById[q.id]) err(`질문 id가 겹칩니다: ${q.id}`);
    qById[q.id] = q;
    if (!QUESTION_TYPES.includes(q.type)) err(`${q.id}: 알 수 없는 질문 형식 ${q.type}`);
    if (['choice', 'multi'].includes(q.type) && !q.options?.length) err(`${q.id}: 선택지가 없습니다`);
    const labels = (q.options ?? []).map(optionLabel);
    for (const x of [].concat(q.locked ?? [], q.default ?? [])) {
      if (q.type === 'multi' && !labels.includes(x)) err(`${q.id}: 기본값·고정값 "${x}"가 선택지에 없습니다`);
    }
    const varSets = (q.options ?? []).filter((o) => typeof o === 'object' && o.vars).map((o) => Object.keys(o.vars).sort().join(','));
    if (varSets.length && (varSets.length !== q.options.length || new Set(varSets).size > 1)) {
      err(`${q.id}: 선택지마다 같은 vars를 정해야 합니다`);
    }
  }

  const checkCondition = (cond, where, allowed) => {
    for (const [key, value] of conditionTerms(cond)) {
      const q = qById[key];
      if (!q) {
        err(`${where}: 없는 질문 ${key}`);
        continue;
      }
      if (allowed && !allowed.includes(key)) err(`${where}: 무료 진단에서 묻지 않는 질문 ${key}`);
      const labels = (q.options ?? []).map(optionLabel);
      if (q.type === 'yes_no' && typeof value !== 'boolean') err(`${where}: ${key}는 true/false로 비교해야 합니다`);
      if (['choice', 'multi'].includes(q.type) && !labels.includes(value)) err(`${where}: ${key}에 없는 선택지 "${value}"`);
    }
  };

  // 데이터베이스
  const dbIds = new Set(config.databases.map((d) => d.id));
  for (const db of config.databases) {
    for (const f of db.fields.map(toField)) {
      if (f.relation && !dbIds.has(f.relation)) err(`${db.id}.${f.name}: 없는 데이터베이스와 연결 ${f.relation}`);
      if (f.options_from && !qById[f.options_from]) err(`${db.id}.${f.name}: 없는 질문 ${f.options_from}`);
    }
  }
  if (config.mini_app) {
    const db = config.databases.find((d) => d.id === config.mini_app.db);
    if (!db) err(`mini_app: 없는 데이터베이스 ${config.mini_app.db}`);
    else {
      if (!db.required) err(`mini_app: ${db.id}는 끌 수 없는(required) 데이터베이스여야 합니다`);
      const names = db.fields.map((f) => toField(f).name);
      for (const n of config.mini_app.capture) if (!names.includes(n)) err(`mini_app: ${db.id}에 없는 칸 ${n}`);
    }
  }

  // 규칙
  const refExists = (ref) => {
    const [kind, id] = ref.split('.');
    return KINDS.includes(kind) && (config[kind] ?? []).some((x) => x.id === id);
  };
  (config.rules ?? []).forEach((rule, i) => {
    const where = `rules[${i}]`;
    checkCondition(rule.when, where);
    for (const action of rule.then ?? []) {
      const [[op, arg]] = Object.entries(action);
      if (['enable', 'disable'].includes(op) && !refExists(arg)) err(`${where}: 없는 항목 ${arg}`);
      if (op === 'guide' && !config.guides?.[arg]) err(`${where}: 없는 안내 ${arg}`);
      if (op === 'flag' && !(config.flags ?? []).includes(arg)) err(`${where}: flags 목록에 없는 ${arg}`);
      if (['add_option', 'add_field'].includes(op) && !dbIds.has(arg.db)) err(`${where}: 없는 데이터베이스 ${arg.db}`);
      if (op === 'add_option') {
        const db = config.databases.find((d) => d.id === arg.db);
        if (db && !db.fields.map(toField).some((f) => f.name === arg.field)) err(`${where}: 없는 칸 ${arg.db}.${arg.field}`);
      }
      if (!['enable', 'disable', 'guide', 'flag', 'add_option', 'add_field'].includes(op)) err(`${where}: 알 수 없는 동작 ${op}`);
    }
  });

  // 무료 진단
  if (config.diagnosis) {
    const d = config.diagnosis;
    for (const id of d.questions) if (!qById[id]) err(`diagnosis: 없는 질문 ${id}`);
    d.recommendations.forEach((r, i) => checkCondition(r.when, `diagnosis.recommendations[${i}]`, d.questions));
    if (!d.default?.product) err('diagnosis: default 추천이 없습니다');
  }

  // 지시문 틀: 모두 켠 답변과 모두 끈 답변으로 실제로 채워 봅니다.
  if (errors.length) return errors;
  for (const ai of Object.keys(config.templateTexts ?? {})) {
    for (const answers of syntheticAnswers(config)) {
      try {
        renderPrompt(config, answers, { ai });
      } catch (e) {
        err(`${ai} 지시문 틀: ${e.message}`);
      }
    }
  }
  return [...new Set(errors)];
}
