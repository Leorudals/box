import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import {
  loadIndustry,
  loadSample,
  validateIndustry,
  renderPrompt,
  renderTemplate,
  toMarkdown,
  buildSetup,
  diagnose,
  hasBatchim,
} from '../tools/lib/engine.mjs';
import { INDUSTRIES, industryDirs, sampleFiles, expectedFile } from '../tools/lib/paths.mjs';

const soccer = loadIndustry(join(INDUSTRIES, 'youth-soccer'));
const soccerSample = (name) => loadSample(join(INDUSTRIES, 'youth-soccer', 'samples', `${name}.yaml`));
const allText = (result) => result.steps.map((s) => s.text).join('\n');

describe('업종 설정 파일', () => {
  for (const dir of industryDirs()) {
    const config = loadIndustry(dir);

    test(`${basename(dir)}: 검사 통과`, () => {
      assert.deepEqual(validateIndustry(config), []);
    });

    for (const { name, file } of sampleFiles(dir)) {
      const sample = loadSample(file);
      const ai = sample.ai ?? 'pickle';
      const result = renderPrompt(config, sample.answers, { ai, adjustments: sample.adjustments });

      test(`${basename(dir)}/${name}: 저장된 예시 지시문과 같음`, () => {
        const out = expectedFile(dir, name, ai);
        assert.ok(existsSync(out), `${out}가 없습니다. npm run update-expected를 실행하세요`);
        assert.equal(
          toMarkdown(config, result, sample.description),
          readFileSync(out, 'utf8'),
          '지시문이 바뀌었습니다. 의도한 변경이면 npm run update-expected로 다시 만드세요',
        );
      });

      test(`${basename(dir)}/${name}: 안전 원칙이 빠지지 않음`, () => {
        const text = allText(result);
        assert.match(text, /전화, 결제, 메시지 발송은 내가 따로 시키지 않는 한 하지 마/);
        assert.match(text, /건강 정보, 가정사/);
        assert.match(text, /사진은 글자를 뽑은 뒤 따로 보관하지 마/);
        assert.doesNotMatch(text, /\{\{|\}\}/, '채워지지 않은 자리가 남아 있습니다');
      });
    }
  }
});

describe('축구 교실 추천 규칙', () => {
  test('차량 운행을 하면 차량 종류·말머리·브리핑이 들어감', () => {
    const text = allText(renderPrompt(soccer, soccerSample('full-vehicle').answers));
    assert.match(text, /종류\(수업\/차량\/대회\/행사\)/);
    assert.match(text, /\[차량\] 반 이름/);
    assert.match(text, /이번 주 차량 일정/);
  });

  test('차량 운행을 하지 않으면 차량이 어디에도 없음', () => {
    const text = allText(renderPrompt(soccer, soccerSample('small-basic').answers));
    assert.doesNotMatch(text, /차량/);
  });

  test('회비를 받지 않으면 회비 데이터베이스와 마감 규칙이 빠짐', () => {
    const result = renderPrompt(soccer, soccerSample('lean-no-fee').answers);
    const text = allText(result);
    assert.match(text, /데이터베이스 3개/);
    assert.doesNotMatch(text, /회비/);
  });

  test('회비 데이터베이스를 고객이 끄면 연결 칸도 함께 빠짐', () => {
    const { answers } = soccerSample('full-vehicle');
    const setup = buildSetup(soccer, answers, { disable: ['databases.records'] });
    const records = setup.items.databases.find((d) => d.id === 'records');
    assert.equal(records.enabled, false);
    const fees = setup.items.databases.find((d) => d.id === 'fees');
    assert.ok(fees.fields.some((f) => f.relation === 'members'), '회원 명부는 켜져 있으므로 연결이 남아야 함');
  });

  test('회원 명부는 끌 수 없고, 이름 칸은 뺄 수 없음', () => {
    const { answers } = soccerSample('small-basic');
    assert.throws(() => buildSetup(soccer, answers, { disable: ['databases.members'] }), /끌 수 없는/);
    assert.throws(() => buildSetup(soccer, answers, { remove_fields: { members: ['이름'] } }), /뺄 수 없는/);
  });

  test('고객이 더하고 뺀 칸이 반영됨', () => {
    const { answers, adjustments } = soccerSample('full-vehicle');
    const step1 = renderPrompt(soccer, answers, { adjustments }).steps[0].text;
    assert.match(step1, /상태\(재원\/휴원\/퇴원\), 등번호/);
    assert.doesNotMatch(step1, /비고/);
  });

  test('건강 정보와 가정사는 답에서 빼도 항상 들어감', () => {
    const { answers } = soccerSample('small-basic');
    const result = renderPrompt(soccer, { ...answers, exclude_info: ['학교 성적'] });
    assert.match(result.steps[0].text, /건강 정보, 가정사, 학교 성적은 어느 데이터베이스에도/);
  });

  test('필수 답변이 빠지면 알려 줌', () => {
    const { answers } = soccerSample('small-basic');
    const { academy_name, has_vehicle, ...rest } = answers;
    const result = renderPrompt(soccer, rest);
    assert.deepEqual(result.missing, ['academy_name', 'has_vehicle']);
  });

  test('없는 질문이나 선택지로 답하면 오류', () => {
    assert.throws(() => buildSetup(soccer, { acadmy_name: 'x' }), /없는 질문/);
    assert.throws(() => buildSetup(soccer, { member_count: '50명' }), /없는 선택지/);
    assert.throws(() => buildSetup(soccer, { pain_points: ['학부모 공지', '회비 안내', '차량 동선', '대회 일정'] }), /3개까지/);
  });

  test('AI를 처음 쓰면 피클 설치 안내가 먼저 나옴', () => {
    const result = renderPrompt(soccer, soccerSample('small-basic').answers);
    assert.deepEqual(
      result.guides.map((g) => g.id),
      ['pickle-install', 'ios-version', 'notion-signup'],
    );
  });
});

describe('무료 진단', () => {
  test('종이 명부 100명 이상이면 세팅 대행 추천', () => {
    const r = diagnose(soccer, { member_count: '100명 이상', roster_method: ['종이', '카톡'] });
    assert.equal(r.product, 'setup_service');
  });

  test('인원 변동이 잦고 AI가 처음이면 세팅 대행 추천', () => {
    const r = diagnose(soccer, { monthly_changes: '16건 이상', ai_tool: '없음' });
    assert.equal(r.product, 'setup_service');
  });

  test('그 밖에는 셀프 이용권 추천, 결과에는 DB 이름과 말머리 2개만', () => {
    const r = diagnose(soccer, {
      member_count: '30명 이하',
      roster_method: ['엑셀'],
      monthly_changes: '5건 이하',
      pain_points: ['학부모 공지'],
      ai_tool: '피클',
    });
    assert.equal(r.product, 'self_pass');
    assert.deepEqual(r.missing, []);
    assert.deepEqual(r.databases, ['회원 명부', '출결·상담 기록', '일정']);
    assert.equal(r.sample_tags.length, 2);
  });

  test('진단 질문이 아닌 답은 무시함', () => {
    const r = diagnose(soccer, { member_count: '30명 이하', monthly_fee: true });
    assert.ok(!r.databases.includes('회비'));
  });
});

describe('틀 채우기', () => {
  test('조사: 받침에 따라 이/가, 을/를, 은/는', () => {
    assert.equal(renderTemplate('{{a|이/가}}', { a: '고학년' }), '고학년이');
    assert.equal(renderTemplate('{{a|이/가}}', { a: '유치부' }), '유치부가');
    assert.equal(renderTemplate('{{a|을/를}}', { a: ['이름', '연락처'] }), '이름, 연락처를');
    assert.equal(renderTemplate('{{a|은/는}}', { a: '3' }), '3은');
    assert.equal(renderTemplate('{{a|이야/야}}', { a: '김철수' }), '김철수야');
  });

  test('받침 판정', () => {
    assert.equal(hasBatchim('명부'), false);
    assert.equal(hasBatchim('기록'), true);
    assert.equal(hasBatchim('2'), false);
    assert.equal(hasBatchim('FC'), false);
  });

  test('조건 블록과 else', () => {
    const t = '{{#if x}}\n켜짐\n{{else}}\n꺼짐\n{{/if}}\n끝';
    assert.equal(renderTemplate(t, { x: true }), '켜짐\n끝');
    assert.equal(renderTemplate(t, { x: false }), '꺼짐\n끝');
    assert.equal(renderTemplate('{{#if !x}}없음{{/if}}', { x: [] }), '없음');
  });

  test('정의되지 않은 값과 겹친 조건은 오류', () => {
    assert.throws(() => renderTemplate('{{없는값}}', {}), /정의되지 않은 값/);
    assert.throws(() => renderTemplate('{{#if a}}{{#if b}}x{{/if}}{{/if}}', { a: true, b: true }), /겹쳐/);
    assert.throws(() => renderTemplate('{{#if a}}x', { a: true }), /짝이 맞지/);
  });
});
