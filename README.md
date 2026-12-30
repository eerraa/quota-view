# Quota View

여러 개의 Claude·Codex 구독이 지금 얼마나 남았는지 한 화면에서 보여 주는 읽기 전용 대시보드입니다. [CPA(EasyCLIProxyAPI)](docs/guide/install.md#필요한-것)를 실행하는 Windows PC에 설치하고, 다른 기기에서는 기기별 토큰으로 봅니다.

*A self-hosted, read-only dashboard for the remaining quota of multiple Claude and Codex subscriptions behind a local CLI proxy. Windows only; the UI and docs are in Korean.*

![계정별 5시간·주간 잔여율을 보여 주는 대시보드](docs/images/dashboard.png)

## 할 수 있는 일

- 지금 쓰는 계정과 CPA가 계정을 쓰는 순서(1순위, 2순위)를 봅니다.
- 계정마다 5시간·주간 잔여율과 초기화까지 남은 시간을 봅니다.
- 선택 사항으로 [OpenAI 관리자 키를 등록](docs/guide/usage.md#openai-api-사용량과-비용)하면 공급자 키별 이미지 처리량과 비용도 확인할 수 있습니다.
- 기기별로 토큰을 발급하고 볼 수 있는 계정과 정보를 정합니다. 계정에 짧은 메모를 붙일 수 있습니다.
- [T3 Code에 등록](docs/guide/usage.md#t3-code에-등록)해 사용량 화면에서 막대그래프로 보거나 [JSON API](docs/agents/api.md)로 읽습니다.
- Tailscale로 다른 기기에서 접속합니다.

계정 이메일을 가져와 표시하지 않고 `Claude 01` 같은 번호로 보여 줍니다. 메모를 붙이면 번호 대신 메모가 이름이 됩니다. 확인하지 못한 값은 추측하지 않고 "확인 불가"나 "만료된 값"으로 표시합니다.

## 빠른 시작

Windows, PowerShell 7, Node.js 24 이상, Python 3.11 이상, 실행 중인 EasyCLIProxyAPI가 필요합니다. 이 저장소를 받은 폴더에서 실행합니다.

```powershell
.\scripts\install.ps1 -CpaPath 'C:\path\to\EasyCLIProxyAPI'
.\scripts\token.ps1 copy MAIN-PC          # 로그인할 토큰을 클립보드로 복사
start http://127.0.0.1:18320/quota
```

붙여 넣고 로그인하면 끝입니다. 그 브라우저는 로그인을 기억합니다.

## 사용 설명서

| 하고 싶은 일 | 문서 |
|---|---|
| 설치, 업데이트, 자동 시작, 제거 | [설치](docs/guide/install.md) |
| 화면 읽는 법, 토큰 발급과 권한 | [사용법](docs/guide/usage.md) |
| 다른 PC나 휴대폰에서 보기 | [원격 접속](docs/guide/remote-access.md) |
| 접속이 안 되거나 값이 이상할 때 | [문제 해결](docs/guide/troubleshooting.md) |

코드를 고치거나 연동하려면 [AGENTS.md](AGENTS.md)에서 시작하세요. AI 에이전트와 개발자를 위한 문서입니다.

## 알아 둘 점

- 공급자 구독 한도와 OpenAI API 사용량을 구분해 표시합니다. 최근 사용 표시는 [내 API 키로 보낸 요청만](docs/guide/usage.md#내-요청만-보기) 볼 수 있지만, 잔여량은 기기별로 나누지 않습니다.
- Anthropic, OpenAI와 관계없는 비공식 도구입니다. 한도를 읽는 데 쓰는 공급자 주소는 공개 API가 아니어서 예고 없이 바뀔 수 있습니다.
- 서비스는 `127.0.0.1`에서만 듣습니다. 외부 공개는 직접 설정할 때만 이루어집니다.

## 라이선스

[MIT](LICENSE)
