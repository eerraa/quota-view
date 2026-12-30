# AGENTS.md

Quota View를 고치는 AI 에이전트와 개발자를 위한 진입점이다. 사용법은 [README.md](README.md)와 `docs/guide/`에 있다.

로컬 CPA(EasyCLIProxyAPI)에 연결된 구독의 잔여량을 보여 주는 읽기 전용 서비스다. Node.js 24 내장 모듈과 Python 표준 라이브러리만 쓴다. 외부 패키지, 빌드 단계, CDN이 없다.

## 먼저 읽을 것

| 작업 | 문서 |
|---|---|
| 구조, 데이터 흐름, 상태 판정, 보안 경계 | [docs/agents/architecture.md](docs/agents/architecture.md) |
| HTTP 응답 형식 | [docs/agents/api.md](docs/agents/api.md) |
| 테스트, 설치 확인, 변경별 체크리스트 | [docs/agents/development.md](docs/agents/development.md) |

## 명령

```powershell
npm test                                  # Node 테스트. 가짜 데이터만 사용
python -I -B test/test_collector.py       # 수집기 테스트
node tools\ui-check.mjs usage artifacts      # 임시 데이터로 대시보드 확인 (ego-lite)
node tools\ui-check.mjs manager artifacts    # 임시 데이터로 토큰 관리 확인
pwsh tools\tailscale-mount.check.ps1      # 가짜 CLI로 Tailscale 스크립트 확인
pwsh tools\autostart.check.ps1            # 임시 바로가기로 자동 실행 스크립트 확인
```

실제 설치가 필요한 검사는 [development.md](docs/agents/development.md#실제-설치가-필요한-검사)에 있다.

## 반드시 지킬 것

1. **비밀과 식별자를 내보내지 않는다.** 토큰, 이메일, 계정 ID, 세션, CPA 관리 키를 출력, 로그, 응답, 소스, 테스트 데이터, 커밋에 남기지 않는다. 원본 객체를 펼치지 말고 이름을 적은 필드만 옮긴다. 사용자가 메모에 직접 적은 이메일만 예외이고, 그 표시 권한을 켠 토큰에만 보낸다.
2. **값을 지어내지 않는다.** 모르는 잔여율은 `null`이고 화면에는 이유를 적는다. 초기화 시각이 지난 값은 잔여율로 보여 주지 않는다.
3. **CPA를 바꾸지 않는다.** CPA의 파일은 읽기만 한다. 모델을 호출하지 않는다. CPA 플러그인의 기록에 기대지 않는다. 기본 CPA만으로 모든 값이 나와야 한다.
4. **권한이 없으면 있다는 사실도 알리지 않는다.** 조회 범위는 집계보다 먼저 적용한다. 새 권한은 없으면 꺼짐으로 읽는다.
5. **웹 서버는 `127.0.0.1`에만 연결하고 외부로 요청하지 않는다.** 관리 기능을 이 서버에 넣지 않는다.
6. **잘못된 구조를 호환성 때문에 남기지 않는다.** 사용자는 소유자 한 명이다. 틀린 필드나 이름은 별칭이나 대체 필드를 덧붙이지 말고 바로 고치고, 필요하면 전면 재설계한다. 다만 저장된 토큰, 권한, 별칭, 메모는 잃지 않게 옮긴다. `/quota/api`와 `/quota/hub`는 T3 Code가 정한 형식이므로 벗어나면 안 된다.
7. **`aliases.json`을 지우거나 새로 만들지 않는다.** 계정 별칭과 조회 권한이 어긋난다.

## 사용자 PC에서 작업할 때

- 저장소를 고쳐도 실행 중인 서비스는 바뀌지 않는다. `scripts\install.ps1`을 실행해야 적용된다.
- 실제 토큰을 재발급하거나 권한을 바꾸지 않는다. 필요한 경우는 임시 데이터로 검사한다.
- Tailscale은 `scripts\tailscale-mount.ps1`로만 바꾼다. Funnel은 인터넷에 공개되므로 사용자의 명시적 동의가 있어야 한다. `serve reset`과 포트 전체 `off`는 쓰지 않는다.
- 브라우저 작업과 화면 검사는 ego-lite(ego-browser)를 기본으로 쓴다. 별도 작업 공간에서 하고 만든 탭은 끝나면 닫는다. Edge는 꼭 필요한 예외에만 격리된 임시 프로필로 쓴다. 자기가 만든 탭과 창을 먼저 닫아 정상 종료하고, 프로세스, 프로필, Alt+Tab에 남은 것이 없는지 확인한다. 남으면 반복과 병렬 실행을 멈추고 알린다. 사용자의 브라우저는 끄지 않는다.
- 이 PC에만 해당하는 주소, 기기 이름, 경로는 저장소가 아니라 `%LOCALAPPDATA%\QuotaView`의 설정에 둔다.

## 글쓰기

- 화면 문구, 문서, 주석은 한국어로 쓴다. `src/collector.py`의 주석은 영어다.
- `README.md`와 `docs/guide/`는 사용자가 할 일을 존댓말로 적는다. 내부 구현은 넣지 않는다.
- `AGENTS.md`와 `docs/agents/`는 구현과 근거를 적는다. 같은 내용을 두 곳에 쓰지 않고 연결한다.
- 동작을 바꾸면 같은 변경에서 해당 문서도 고친다.
