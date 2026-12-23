# AI 업무 패키지 상담 웹앱

고객이 쓰는 AI 비서(피클 등)에 업종별 노션 틀, 캘린더 기록 규칙, 사진 등록 미니앱을 세팅하도록
상담하고 세팅 지시문을 만들어 주는 웹앱입니다. 계획은 [docs/webapp-dev-plan.md](docs/webapp-dev-plan.md)에 있습니다.

## 지금 있는 것 (0단계)

| 폴더 | 내용 |
| --- | --- |
| `industries/<업종>/industry.yaml` | 업종 설정: 질문, 데이터베이스, 캘린더 말머리, 브리핑, 추천 규칙, 무료 진단 |
| `industries/<업종>/templates/pickle/` | 피클용 단계별 지시문 틀 (step1~5) |
| `industries/<업종>/samples/` | 답변 예시와, 그 답변으로 만든 지시문(`expected/`) |
| `tools/` | 지시문 생성기. 1단계부터 웹앱도 같은 코드를 씀 |
| `tests/` | 자동 시험 |
| `docs/phase0/` | 피클 시험 키트, 시험용 가상 신청서, 계정 준비 안내 |
| `tools/gemini/`, `.claude/skills/gemini-media/` | 영상 분석·음성 요약·그림 생성을 agy로 제미나이 4에게 맡기는 도구. 안내는 [docs/gemini-media-setup.md](docs/gemini-media-setup.md), 연결 원리는 [docs/gemini-connection-explained.md](docs/gemini-connection-explained.md) |

## 명령

```bash
npm install
npm test                                   # 설정 검사와 지시문 시험
npm run update-expected                    # 설정을 고친 뒤 예시 지시문 다시 만들기
npm run render -- industries/youth-soccer industries/youth-soccer/samples/small-basic.yaml
npm run render -- industries/youth-soccer industries/youth-soccer/samples/small-basic.yaml --diagnosis
npm run render -- industries/youth-soccer --check
npm run media -- check                     # 제미나이(agy) 연결 확인. video/audio/image도 같은 방식
```

## 지시문 틀 문법

| 쓰는 법 | 뜻 |
| --- | --- |
| `{{academy_name}}` | 답변이나 계산된 값으로 채움. 목록은 쉼표로 이어 붙임 |
| `{{class_names\|이/가}}` | 값 뒤에 받침에 맞는 조사를 붙임 (받침 있음/없음) |
| `{{db.members}}` | 데이터베이스 이름 |
| `{{databases_block}}`, `{{tags_block}}`, `{{briefing_block}}` | 규칙과 고객 선택을 반영한 목록 |
| `{{#if monthly_fee}}...{{else}}...{{/if}}` | 조건 블록 (`!`로 반대). 겹쳐 쓸 수 없음 |

정의되지 않은 값을 쓰면 오류가 나므로, `npm test`가 통과하면 모든 답변 조합에서 빈 자리가 남지 않습니다.
