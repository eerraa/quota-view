# 개발과 검증

## 테스트

| 명령 | 범위 | 실제 데이터 |
|---|---|---|
| `npm test` | 판정, 범위, 인증, HTTP, 관리 API, CLI | 쓰지 않음 |
| `python -I -B test/test_collector.py` | 수집 규칙, 요금제, 우선순위와 최근 사용, API 키, CPA 메모 예시와 독립 모드(`-I`) 진입점 | 쓰지 않음 |
| `python -I -B test/test_usage.py` | 관리 API 모의 응답, 키 대조와 비용, 메모 예시, 표준 입력을 받는 `-I` 진입점, 임시 경로 전용 Windows 자격 증명 쓰기와 삭제 | 쓰지 않음 |
| `node tools\ui-check.mjs inactive <캡처 폴더>` | 대시보드의 비활성 구독 표시 | 쓰지 않음 |
| `node tools\ui-check.mjs usage <캡처 폴더>` | 사용 순서, 사용 중, 메모, 상태 필터, 320~1600px | 쓰지 않음 |
| `node tools\ui-check.mjs keys <캡처 폴더>` | API 비용, 소액과 미집계 구분, 조회 범위 변경 | 쓰지 않음 |
| `node tools\ui-check.mjs routes <캡처 폴더>` | 최근 사용 경로, 권한, 묶음·접근성·완료 표시와 320px 화면 | 쓰지 않음 |
| `node tools\ui-check.mjs manager <캡처 폴더>` | 토큰 관리 화면 전체 흐름 | 쓰지 않음 |
| `pwsh tools\autostart.check.ps1` | 자동 실행 켜기, 끄기, Windows 설정에서 끈 상태. 임시 폴더와 임시 레지스트리 키 사용 | 쓰지 않음 |
| `pwsh tools\tailscale-mount.check.ps1` | Tailscale 스크립트. 임시 서버와 가짜 CLI 사용 | 쓰지 않음 |

Node, Python, Tailscale 검사는 동시에 실행해도 된다. 임시 데이터를 쓰는 `ui-check`도 서로 동시에 실행해도 되고, 여섯 개를 함께 돌리면 30초쯤 걸린다. `flow`와 `layout`은 같은 로그인을 쓰므로 하나씩 실행한다. `tools/ui-check.mjs`는 이름을 확인한 뒤 `tools/ui/<검사 이름>.mjs` 하나만 불러온다. 이름을 생략하면 실제 설치를 쓰는 `flow`가 실행된다. 모르는 이름을 주면 토큰을 읽거나 브라우저를 쓰지 않고 사용법을 출력한다.

화면 검사는 ego-lite에서 한다. `ui-check.mjs`는 `ego-browser nodejs`로 검사를 실행하고, 통과, 오류, 시간 초과, 취소 어느 경우든 자기가 만든 작업 공간을 이름으로 찾아 닫은 뒤 목록에서 빠졌는지 확인한다. 닫지 못하면 실패다.

ego-lite의 작업 공간은 사용자의 브라우저 프로필을 함께 쓴다. 쿠키는 포트를 구분하지 않으므로 `127.0.0.1`로 열면 사용자의 대시보드 로그인이 바뀐다. 그래서 실제 설치는 `localhost`로, 임시 대시보드는 `<검사 이름>.localhost`로 열고, 끝나면 그 주소의 데이터만 지운다. 관리 화면은 `127.0.0.1`에서만 열리므로 쿠키를 빼고 지운다. 여기서 쿠키까지 지우면 포트가 달라도 사용자가 로그아웃된다. 프로필 전체의 쿠키나 캐시를 지우는 명령은 쓰지 않는다. 사용자가 설치한 확장 프로그램의 오류는 세지 않는다.

`browser.mjs`는 화면 조작과 오류 수집을, `fixtures.mjs`는 임시 서버와 데이터를 맡고, `dashboard.mjs`는 임시 대시보드의 로그인과 화면 조작을 맡는다. 실제 전달 파일은 `flow`와 `layout`이 불러오는 `live.mjs`에서만 읽는다.

캡처 폴더의 기본값은 Git이 무시하는 `artifacts/`다. 화면을 바꿨다면 캡처를 직접 열어 본다.

문서의 이미지는 임시 데이터로 만든다. `node tools\ui-check.mjs docs docs\images`

## 실제 설치가 필요한 검사

```powershell
.\scripts\install.ps1
node tools\verify-live.mjs                 # 응답을 수집본과 대조하고 식별자 유출을 검사
node tools\ui-check.mjs flow artifacts     # 로그인, 정렬, 필터, 로그아웃
node tools\ui-check.mjs layout artifacts   # 320~1600px 화면 폭
```

- `%LOCALAPPDATA%\QuotaView\handoff`의 토큰을 읽는다. `MAIN-PC`의 전달 파일이 있어야 한다.
- 현재 권한에 맞춰 검사하고 권한을 바꾸지 않는다.
- `verify-live`는 인터넷 접속을 허용하지 않은 토큰으로 일부러 시도한다. 10분 안에 여러 번 실행하면 인증 실패 제한(10회)에 걸릴 수 있다.
- 수집기가 파일을 바꾸는 순간에는 값 대조가 어긋날 수 있다. 한 번 더 실행해 확인한다.

설치 스크립트는 `src`, `public`, `scripts`의 정해진 확장자만 복사하고 직전 버전을 `app.prev`로 남긴다. 새 종류의 파일을 추가하면 `install.ps1`의 확장자 목록도 고친다.

## 변경별 체크리스트

**조회 권한 추가**
1. `permissions.mjs`의 표에 행을 추가한다. 표의 순서가 관리 화면, CLI 도움말과 목록의 순서다. 저장 필드, CLI 옵션, 이름과 설명을 정한다. 먼저 기존 권한에 넣을 수 없는지 확인한다([기준](architecture.md#조회-범위와-비활성-구독)). 별도 CLI 옵션이나 HTML 체크박스를 추가하지 않는다.
2. 켜고 끄는 권한은 저장된 값이 불리언 `true`일 때만 켜진다. 단계가 있는 권한(`activity`)은 표의 `levels`에 적고, 목록에 없는 값은 가장 좁은 단계로 읽는다. 저장할 때 빠졌거나 형식이 다른 값은 거부한다. 새 토큰의 처음 값은 `newScope`가 정한다.
3. 실제 조회 제한은 `viewer-access.mjs`에서 적용한다. 권한이 없으면 필드 자체를 빼고 응답 전문에 새 정보가 없는지 확인한다.

**API 필드 변경**: 틀린 필드는 고치거나 없앤다. 옛 필드를 함께 남기지 않는다. 대시보드와 [api.md](api.md)를 같이 고치고, `/quota/api/details`를 읽는 다른 프로그램이 있으면 사용자에게 알린다. `/quota/api`와 `/quota/hub`는 T3 Code 형식 그대로 둔다.

**T3 Code 표시 변경**: `/quota/api`의 막대는 `t3-quota.mjs`의 `toT3`, `/quota/hub`는 `hub.mjs`가 만든다. 형식은 [api.md](api.md#quotahub-t3-code-cliproxyapi-허브)에 있다. 창을 추가하면 양쪽을 확인한다.

**요금제 추가**: `account-state.mjs`의 `PLANS`와 `PLAN_ORDER`를 함께 고친다. 같은 코드도 공급자마다 뜻이 다르다. 공식 이름을 확인하고 넣는다.

**대시보드 변경**: 값은 `textContent`로만 넣는다. CSP가 인라인 스크립트와 스타일 속성을 막는다. 활성 창은 5초, 보이지만 활성이 아닌 창은 30초마다 읽고 가려진 탭은 돌아올 때 읽는다. 내용이 같으면 다시 그리지 않고, 달라져도 필터, 펼친 상태, 초점을 유지한다. 정상 상태는 글자로 적지 않고 예외만 적는다. 계정 줄의 높이는 내용과 관계없이 같아야 한다. 새 정보는 줄을 더하지 말고 정해진 자리(첫 줄 끝은 값의 시각, 둘째 줄은 요금제, 예외 상태와 사용 현황, 주간 칸은 모델별 한도)에 넣고, 자리가 모자랄 때 숨길 것은 줄의 끝에 둔다. `ui-check`가 폭마다 높이를 비교한다. 라이트와 다크, 320px 폭을 확인한다. 색만으로 뜻을 전하지 않는다.

**경로나 새 파일 접근 추가**: 서버가 읽는 파일이면 `start.ps1`의 `--allow-fs-read`에도 넣는다. 빠지면 테스트는 통과하고 설치 후에만 실패한다.

## 커밋하기 전에

- 실제 주소(`*.ts.net`), 기기 이름, 사용자 폴더, 이메일이 들어가지 않았는지 `git diff`를 확인한다. 예시는 `example.ts.net`과 `Work-Mac`, `Public-PC`를 쓴다.
