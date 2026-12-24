# 성탄축하의 밤 그림 (2026-12-24, 누가복음 2:15-20)

설교 「하나님께 영광을 돌리고 찬송을 드리리라」의 흐름에 맞춘 화면용 그림 6장 계획입니다.

| 장 | 파일 이름 | 설교 위치 | 화면 자막 (개역개정) |
| --- | --- | --- | --- |
| 1 | 01-night-field | 들어가며 | 그 지역에 목자들이 밤에 밖에서 자기 양 떼를 지키더니 (2:8) |
| 2 | 02-angels-news | 들어가며 | 오늘 다윗의 동네에 너희를 위하여 구주가 나셨으니 곧 그리스도 주시니라 (2:11) |
| 3 | 03-hurry-to-bethlehem | 1. 기뻐하며 달려갔습니다 | 이제 베들레헴으로 가서 … 이 이루어진 일을 보자 (2:15) |
| 4 | 04-manger | 2. 영광을 돌리고 찬송했습니다 | 빨리 가서 마리아와 요셉과 구유에 누인 아기를 찾아서 (2:16) |
| 5 | 05-praising-return | 2. 영광을 돌리고 찬송했습니다 | 하나님께 영광을 돌리고 찬송하며 돌아가니라 (2:20) |
| 6 | 06-we-return-singing | 맺으며 | 우리도 찬송하며 돌아갑니다 |

- 그림체와 인물 모습은 `scenes.json`의 `style`에 있습니다. 1~5장은 같은 목자 세 사람이 나옵니다.
- 아기 예수님은 얼굴을 그리지 않고 강보와 부드러운 빛으로만 표현합니다.
- 그림 안에는 글자를 넣지 않고, 자막은 슬라이드에서 얹습니다.

## 그리는 순서

1장을 먼저 그려 목자들의 모습을 정한 뒤, 2~5장은 1장을 기준 그림으로 삼아 같은 모습으로 그립니다. 6장은 오늘날 성도들이라 기준 그림 없이 그림체만 맞춥니다.

```bash
node tools/gemini/agy-media.mjs image sermons/261224-christmas-eve/scenes.json --only 1 --size 1600x900 --format jpg --save-to ~/Desktop/성탄축하의밤-그림
# 위 결과 폴더를 DIR로
node tools/gemini/agy-media.mjs image sermons/261224-christmas-eve/scenes.json --only 2,3,4,5 --ref "$DIR/scene-1.png" --into "$DIR" --size 1600x900 --format jpg --save-to ~/Desktop/성탄축하의밤-그림
node tools/gemini/agy-media.mjs image sermons/261224-christmas-eve/scenes.json --only 6 --into "$DIR" --size 1600x900 --format jpg --save-to ~/Desktop/성탄축하의밤-그림
```
