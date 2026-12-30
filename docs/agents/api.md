# API

다른 프로그램에서 잔여량을 읽을 때 쓴다. 로컬 주소는 `http://127.0.0.1:18320`이고 원격 주소는 [원격 접속](../guide/remote-access.md)에서 정한다.

상세 응답의 `source.updatedAt`은 수집기가 CPA를 확인한 시각이다. 한도를 관측한 시각은 창마다 `observedAt`에 있다. CPA에서 비활성화한 계정과 API 키 연결은 모든 API의 목록과 집계에서 제외한다. 비활성 구독의 개수와 목록은 상세 응답에만 `disabledSubscriptions`로 따로 담는다.

모든 데이터 API는 `Authorization: Bearer <조회 토큰>`이 필요하다. URL에 토큰을 넣으면 400을 반환한다. 응답은 `no-store`이며 리다이렉트하지 않는다.

한도는 **공급자 구독 계정** 기준이다. 상세 응답은 조회 범위 안에 있는 활성 API 키 연결도 `type: "api_key"`와 `providers[].apiKeys`로 표시한다. 공급자는 [API 유형](#api-유형)이다. API 키에는 구독 잔여율이나 선불 잔액을 제공하지 않는다.

## `GET /quota/api`: T3 Code HTTP quota source v1

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "codex-07",
      "label": "🟪 Codex 01 · Pro 200 · 1순위",
      "windows": [
        { "id": "weekly", "kind": "weekly", "label": "▰▰▰▰▰▰▰▰▱▱ 주간 🟢", "usedPercent": 17, "resetsAt": "2027-01-04T07:00:00.000Z" }
      ]
    }
  ]
}
```

- `kind`: 5시간 → `session`, 주간 → `weekly`, 월간 → `monthly`, 모델별 주간과 그 외 → `other`
- `usedPercent`는 **사용률**(0~100)이다. 잔여율은 `100 - usedPercent`.
- 규격에 "모름"이 없으므로 만료·결측 창은 넣지 않는다. 오래된 값은 라벨에 `주간 · 7시간 전 관측 ⚪`처럼 적는다.
- T3 Code가 이 응답을 글자로만 그려서 색 표시와 막대를 `label`에 넣는다. 계정 앞에는 공급자 색(🟧 Claude, 🟪 Codex)을, 한도 줄 끝에는 그 창의 상태색을 둔다. 🟢, 🟡(20% 이하), 🔴(5% 이하), ⚪(값이 없거나 오래됨). 소진, 제한, 재로그인은 이름 뒤 문구로 알린다. 창은 **잔여율** 막대 10칸이다. 이름은 상세 응답의 `name`이고 뒤에 요금제, 순위, 사용할 수 없는 이유를 잇는다. 메모가 이름이면 공급자나 API 유형을 이름 바로 뒤에 적는다(`개발용 · Codex · Pro 200 · 1순위`). 배열은 공급자, 순위 순서다. 라벨은 표시용이므로 해석하지 말고 `id`, `kind`, `usedPercent`를 쓴다.
- 5시간 창이 `pending`이나 `expired`이면 줄을 만들 수 없으므로 이름 뒤에 각각 `5시간 갱신 대기`, `5시간 최근 값 없음`을 적는다. 5시간과 주간은 함께 관측되므로, 주간만 더 늦게 관측된 계정은 5시간 한도가 없어진 것으로 보고 적지 않는다.
- 보여줄 값이 전혀 없는 계정은 `windows: []`와 `(현재 값 없음)` 라벨로 남긴다.
- API 키는 [상세 응답](#get-quotaapidetails-대시보드와-플러그인용)에 `apiUsage` 필드가 있는 키만(`null` 포함) 구독 뒤에 `🔑 제작팀 · OpenAI API · 이번 달 $12.45 (12/28까지) · 조직 잔액 $45.25 (12/28 입력)`처럼 넣는다. T3 Code가 창마다 `% left`를 붙이므로 `windows`는 비우고 금액을 이름에 적는다. 비용을 모르면 `이번 달 비용 확인 불가`로 적는다. 허브 형식에는 적을 곳이 없어 보내지 않는다.
- `providerInstanceId`는 받는 쪽 T3 Code의 설정값이라 서버가 알 수 없어 보내지 않는다. 따라서 스레드 상세 카드에 자동으로 연결되지는 않는다.

## `/quota/hub`: T3 Code CLIProxyAPI 허브

T3 Code는 허브로 연결한 계정만 막대그래프로 그린다. 그래서 허브 응답 중 T3 Code가 읽는 두 가지만 같은 형식으로 답한다. 허브 URL은 `/quota/hub`, 관리 키는 조회 토큰이다. 관리 기능은 없고 CPA나 공급자로 요청을 전달하지 않는다.

| 요청 | 응답 |
|---|---|
| `GET /quota/hub/v0/management/auth-files` | `{ "files": [{ "id": "01 1순위 · Codex", "auth_index": "codex-07", "provider": "codex", "disabled": false, "id_token": { "plan_type": "pro" } }] }` |
| `POST /quota/hub/v0/management/api-call` | `{ "status_code": 200, "body": "<공급자 형식의 JSON 문자열>" }` |

- T3 Code는 `id`를 화면 이름으로 쓰고 사용량은 `auth_index`로 묻는다. 그래서 `id`에 표시 이름을, `auth_index`에 고정 `id`를 넣는다. 막대에는 이름의 앞 대여섯 글자만 보인다. 상세 응답의 `name`이 메모이면 그대로 앞에 두고(`메모 · 1순위 · Claude Ultra`), 자동 번호이면 공급자 이름보다 번호를 앞에 둔다(`01 1순위 · Claude Ultra`). `labels`로 이름을 정한 계정은 그 이름이 앞이다. 이름이 겹치면 `이름 (claude-01)`로 구분한다. T3 Code는 이메일이 없으면 `id`로 계정을 식별하므로 공급자가 달라도 겹치면 안 된다.
- `api-call`은 `method`가 `GET`이고 `url`이 그 공급자의 사용량 주소일 때만 답한다. 다른 주소, 없는 계정, 권한 밖의 계정은 모두 `status_code: 404`다. 재로그인이 필요한 계정은 401이다.
- 형식에 관측 시각을 적을 곳이 없어 `fresh`이거나 최근 1시간 안에 관측한 창만 보낸다. 요청이 없던 계정은 130분까지 `fresh`다. 나머지 계정은 수집기가 값이 30분이 되기 직전에 갱신하지만 조회가 늦거나 한 번 실패하면 30분을 넘길 수 있어, 30분으로 자르면 정상 계정이 잠깐씩 사라진다. 값이 하나도 없는 계정은 T3 Code가 막대 대신 안내 문구로 알린다.
- Claude와 Codex 구독만 보낸다. 비활성 구독은 넣지 않는다. 요금제를 모르면 `id_token`과 `plan_type`을 빼고 이름에도 넣지 않는다. T3 Code는 Claude 요금제를 항상 `Claude Subscription`으로 적으므로 이름에 넣는다.
- `auth-files/models`는 만들지 않는다. 모델 목록을 모르는데 빈 목록을 보내면 "쓸 수 있는 모델이 없음"이라는 뜻이 된다.
- Bearer만 받고 브라우저 세션은 거부한다. 인증, 인터넷 접속 제한, 요청 제한, 503은 다른 데이터 API와 같다.
- T3 Code의 공개 규격이 아니라 0.x Nightly(2026-12-28)의 동작에 맞췄다. T3 Code에서 막대가 사라지면 이 형식부터 확인한다.

## `GET /quota/api/details`: 대시보드와 플러그인용

```json
{
  "version": 1,
  "metric": "provider_subscription_quota",
  "generatedAt": "2026-12-28T07:50:00.000Z",
  "viewer": { "name": "Work-Mac" },
  "source": { "status": "ok", "updatedAt": "2026-12-28T07:49:58.000Z", "ageSeconds": 2 },
  "thresholds": { "freshMinutes": 30, "pendingMinutes": 15, "sourceStaleMinutes": 30 },
  "providers": [{ "id": "codex", "label": "Codex", "subscriptions": 24, "apiKeys": 0, "counts": { "available": 1, "unverified": 20, "unknown": 3 } }],
  "accounts": [{
    "id": "codex-01", "name": "Codex 02", "label": "Codex 02", "provider": "codex", "providerLabel": "Codex", "plan": "team", "planLabel": "Team", "type": "subscription",
    "availability": { "status": "unverified", "until": null },
    "lastObservedAt": "2026-12-28T00:05:00.000Z",
    "windows": [
      { "id": "five_hour", "kind": "five_hour", "label": "5시간", "state": "expired", "usedPercent": null, "remainingPercent": null, "resetsAt": "2026-12-28T05:05:00.000Z", "observedAt": "2026-12-28T00:05:00.000Z" }
    ]
  }]
}
```

| 필드 | 값 |
|---|---|
| `source.status` | `ok`, `stale`(30분 넘게 수집하지 못해 이전 값을 보냄), `unavailable`(수집한 적이 없거나 읽을 수 없음) |
| `windows[].state` | `fresh`, `stale`(값은 `observedAt` 당시 기준), `pending`, `expired`, `missing`. 뒤의 셋은 비율이 `null` |
| `availability.status` | `available`, `unverified`, `unknown`, `limited`, `exhausted`, `auth_error`, `not_applicable` |
| `plan`, `planLabel` | 요금제 코드와 표시 이름. 이름은 공급자별로 정한다. Codex는 `prolite` / `Pro 100`, `pro` / `Pro 200`, `promax` / `Pro 500`, Claude는 `pro` / `Pro`, `max_5x` / `Max`, `max_20x` / `Ultra`이다. 모르는 코드는 추측하지 않고 코드를 그대로 풀어 적는다. 요금제 정보가 없으면 `null` / `요금제 미확인`, API 키 연결은 둘 다 `null`. |
| `id`, `label` | `id`는 계정마다 고정이며 권한 설정과 T3 연결에 쓴다. 앞부분으로 공급자를 추측하지 않는다. 처음 정할 때의 이름이라 `provider`와 다를 수 있다. `label`의 번호는 활성 계정을 요금제 높은 순으로 매긴 것이라 요금제나 활성 계정이 바뀌면 달라진다. 배열도 이 순서다. |
| `name` | 화면에 적을 이름. `note`가 있으면 메모이고, 없으면 `label`이다. 응답에 있는 같은 공급자의 활성 계정과 이름이 겹치면 `03 · 메모`처럼 번호를 앞에 붙인다. 비활성 목록은 따로 센다. `name`이 `label`과 다르면 공급자를 알 수 없으므로 여러 공급자가 섞이는 곳에는 `providerLabel`을 함께 적는다. 바뀔 수 있으므로 저장하거나 비교할 때는 `id`를 쓴다 |
| `usageOrder` | CPA가 쓰는 순서. `{ "rank": 1, "of": 2, "current": true }`. 1을 먼저 쓴다. `current`는 막히지 않은 계정이 있는 가장 앞 순위. API 키 연결이거나 순서를 모르면 `null`. 우선순위 숫자는 보내지 않는다 |
| `lastUsedAt` | 토큰의 `activity`가 `own`이나 `all`일 때만 있는 필드. 이 계정의 마지막 요청이 끝난 시각(ISO). `own`이면 이름이 같은 API 키의 요청만 보고, 확인하지 못하면 `null`이다. `all`에서 ECPA 기록을 읽지 못하면 그 요청이 있던 10분 구간의 끝이다. 어느 쪽이든 약 200분 안에 없으면 `null` |
| `inUse` | `lastUsedAt`과 같은 권한이 있을 때만 있는 필드. 마지막 요청이 1분 안에 끝났으면 `true`. ECPA 기록이 없으면 `all`은 15분 안으로 넓혀 판단하고, `own`은 `null`이다. 진행 중인 요청은 끝난 뒤에야 반영된다 |
| `note` | 토큰에 `showNotes` 권한이 있을 때만 있는 필드. 계정 메모(40자 이내) 또는 `null`. `disabledSubscriptions.accounts[]`에도 붙는다 |
| `type` | `subscription`, `api_key`(구독 한도 없음) |
| `disabledSubscriptions` | CPA에서 꺼 둔 구독. 항상 있는 최상위 필드. `{ "count": 22, "accounts": [{ "id", "name", "label", "provider", "providerLabel", "plan", "planLabel" }] }`. 계정 범위가 똑같이 적용되고 API 키 연결은 빠진다. 한도를 수집하지 않으므로 창과 잔여율이 없다. `accounts`와 `providers`에는 영향을 주지 않는다. `source.status`가 `unavailable`이면 `count`를 0개로 해석하지 않는다 |

### API 유형

CPA의 설정 구역과 주소로 정한다. 하나뿐인 유형은 `label`에 번호를 붙이지 않는다.

| `provider` | `providerLabel` | CPA 설정 |
|---|---|---|
| `openai-api` | OpenAI API | `codex`, `openai-compatibility` 중 주소가 `api.openai.com`인 것 |
| `openai-compatible-api` | OpenAI 호환 API | 위 두 구역의 나머지 |
| `claude-api` | Claude API | `claude` 중 주소가 없거나 `api.anthropic.com`인 것 |
| `claude-compatible-api` | Claude 호환 API | `claude`의 나머지 |
| `gemini-api` | Gemini API | `gemini`, `interactions` |
| `vertex-api` | Vertex API | `vertex` |
| `meta-api` | Muse API | `meta` |
| `xai-api` | Grok API | `xai` |
| `other-api` | 유형을 모르는 API | 위에 없는 유형. 수집기가 새 구역을 보내기 시작했는데 표시 이름을 정하지 않은 경우 |

`activity`와 `recentRoutes`는 상세 응답의 최상위 필드다. 토큰의 `activity`가 `own`이나 `all`일 때만 있다. `recentRoutes`는 최근 기록을 읽을 수 없거나 `keyFound`가 `true`가 아니면 `null`이다.

| `activity` | 의미 |
|---|---|
| `{ "scope": "all" }` | 모든 API 키의 요청을 합친 값 |
| `{ "scope": "own", "keyFound": true }` | 토큰과 이름이 같은 API 키의 요청만 센 값 |
| `{ "scope": "own", "keyFound": false }` | 이름이 같은 API 키가 없음. 화면이 관리자에게 알리라고 안내한다 |
| `{ "scope": "own", "keyFound": null }` | API 키 이름이나 사용 기록을 확인하지 못함 |

API 키의 이름은 자기 것도 응답에 넣지 않는다.

```json
{ "recentRoutes": { "windowSeconds": 60, "routes": [
  { "runtime": "codex", "runtimeLabel": "Codex", "model": "gpt-6.2-astra", "accountId": "codex-01", "completed": 12, "lastAt": "2026-12-28T07:49:58.000Z" }
] } }
```

`routes: []`는 조회 범위 안의 활성 구독과 API 연결에서 최근 1분에 끝난 요청이 없다는 뜻이다. 각 행은 실행 환경·모델·고정 계정 별칭별 완료 건수와 마지막 종료 시각(ISO)이다. 실패·취소된 요청도 완료에 포함되며 진행 중인 요청은 포함되지 않는다. `runtime`은 모델을 실제로 쓴 도구로 `claude-code`, `codex`, `antigravity`, `pi`, `deepseek-harness`, `image-bridge` 중 하나이며 모르면 `runtimeLabel`과 함께 `null`이다. T3 Code처럼 도구를 띄우기만 하는 프로그램은 적지 않는다. 모델을 모르면 `model`이 `null`이다. T3·허브 응답에는 경로를 보내지 않는다.

상세 응답에는 `showApi` 권한이 있으면 볼 수 있는 `openai-api` 연결에 `accounts[].apiUsage`와 `accounts[].apiBalance`를 추가한다. 권한이 없으면 두 필드 모두 없다. `apiUsage`는 수집되지 않았거나 실패, 중복, 1시간 경과, UTC 날짜 변경 시 `null`이다. 값이 있으면 `observedAt`(ISO 수집 시각), `today`, `month`를 포함한다. 각 기간은 UTC 자정 또는 월초부터 관측 시각까지다.

| 기간 필드 | 의미 |
|---|---|
| `images`, `requests` | 이미지 처리 장수와 이미지 모델 요청 횟수 |
| `usd` | 해당 키에 귀속된 전체 API 비용(USD). 조정액으로 음수일 수 있음 |
| `partial` | 버킷 누락 또는 키 귀속이 불가능한 항목 포함. 해당 지표를 확인할 수 없으면 숫자 대신 `null` |
| `reportedUsd`, `costThrough` | 오늘의 비용 버킷만 누락되고 전일까지 연속 집계됐을 때 월 누계와 마지막 UTC 날짜(포함). 이때 기존 `usd`는 `null`이다 |

`apiBalance`는 사용자가 적은 조직 잔액 `{usd, recordedAt}`이다. 적지 않았거나 연결된 적이 없으면 `null`이다. 비용 조회가 실패했거나 오래되어 `apiUsage`가 `null`이어도 마지막으로 연결된 키에 그대로 남는다. 같은 조직의 잔액을 연결된 각 키에 표시하므로 합산하지 않는다. 관리자 키의 메모는 어느 응답에도 없다.

판정 기준은 [구조](architecture.md#상태-판정)에 있다. 새 필드가 추가될 수 있으니 모르는 필드는 무시한다.

## 오류

`{ "error": { "code", "message" } }`

| 상태 | 의미 |
|---|---|
| 400 | URL에 인증 정보가 있음 |
| 401 | 토큰 없음·오류·폐기됨, 또는 인터넷 접속을 허용하지 않은 토큰 |
| 421 | 허용되지 않은 Host |
| 429 | 분당 240회 초과, 또는 10분에 인증 실패 10회. `Retry-After` 참고 |
| 503 | 수집 데이터를 읽을 수 없음. 데이터가 0개라는 뜻이 아니다 |

## Paseo 플러그인에서 쓰기

공식 [플러그인 문서](https://paseo.sh/docs/reference/plugins)의 `server.registerUsageSource`(Paseo 0.11 이상)가 맞는 연결 지점이다. 이 저장소에는 플러그인이 없다. 아래는 문서를 근거로 한 대응 관계이며 `UsageWindow`의 정확한 타입은 SDK에서 확인한다.

| Paseo | 이 API |
|---|---|
| `discover(scope)` → `UsageAccount.key`, `label` | `accounts[].id`(그대로 사용 가능), `name`. `scope.kind === "session"`이면 `[]` |
| `fetch(input)` → `status: "available"`, `windows` | `usedPercent !== null`인 창. `stale`이면 `observedAt`도 전달 |
| `status: "unavailable"` | `not_applicable`, 또는 값이 있는 창이 없음 |
| `status: "error"`, `retryAt` | 429·503과 `Retry-After` |
| 창 길이 `durationSeconds` | 5시간 18000, 주간 604800 |

- 호출은 플러그인의 **서버(데몬)** 쪽에서 한다. 이 서비스는 CORS를 열지 않으므로 다른 출처의 브라우저 코드에서는 읽을 수 없다.
- 토큰을 `input`이나 결과에 넣지 않는다. 사용자 전용 파일이나 키체인의 위치만 넘기고 `fetch`에서 읽는다.
- 플러그인용 조회자를 따로 발급하면(예: `Work-Mac-Paseo`) 브라우저 토큰과 별개로 폐기할 수 있다.
