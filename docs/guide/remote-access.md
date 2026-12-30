# 원격 접속

다른 기기에는 아무것도 설치하지 않습니다. Tailscale로 이 PC의 `/quota` 주소를 열고, 그 기기용 토큰을 전달합니다.

| 방식 | 접속할 수 있는 곳 | 알맞은 경우 |
|---|---|---|
| `Tailnet` | 내 tailnet에 연결된 기기 | 내 노트북, 휴대폰. 보통은 이쪽을 씁니다 |
| `Funnel` | 인터넷 전체 | Tailscale을 설치할 수 없는 기기 |

> **Funnel을 쓰면 로그인 화면이 인터넷에 공개됩니다.** 토큰이 없으면 데이터는 보이지 않지만, 꼭 필요할 때만 쓰세요.

## 1. 토큰 만들기

[토큰 관리](usage.md#토큰과-권한)에서 그 기기의 토큰을 새로 발급합니다. `Tailnet`으로 연결할 기기라면 그대로 발급하면 됩니다. `Funnel` 주소로 접속할 기기만 **인터넷에서도 접속 허용**을 켜세요. 남에게 줄 토큰이면 볼 수 있는 계정과 정보도 줄이세요.

## 2. 주소 허용하기

`%LOCALAPPDATA%\QuotaView\data\settings.json`에 이 PC의 Tailscale 이름과 포트를 적고 서비스를 다시 시작합니다.

```json
{ "allowedHosts": ["my-pc.example.ts.net:9443"] }
```

```powershell
.\scripts\stop.ps1; .\scripts\start.ps1
```

## 3. 연결하기

`-Apply`를 빼면 실행할 명령만 보여 줍니다. 먼저 확인한 뒤 적용하세요.

```powershell
# 내 tailnet에만
.\scripts\tailscale-mount.ps1 -Access Tailnet -Port 9443
.\scripts\tailscale-mount.ps1 -Access Tailnet -Port 9443 -Apply

# 인터넷에 공개 (443, 8443, 10000 포트만 가능)
.\scripts\tailscale-mount.ps1 -Access Funnel -Port 10000 -Apply -ConfirmPublic
```

이제 `https://my-pc.example.ts.net:9443/quota`로 접속합니다. T3 Code에는 끝에 `/hub`를 붙인 주소를 넣습니다. 자세한 방법은 [T3 Code에 등록](usage.md#t3-code에-등록)에 있습니다.

이미 다른 서비스가 쓰는 포트에도 추가할 수 있습니다. 스크립트는 `/quota`만 더하고 나머지 설정이 그대로인지 확인합니다. **같은 포트에 `tailscale serve`나 `tailscale funnel`을 직접 실행하지 마세요.** 그 포트의 공개 상태가 통째로 바뀔 수 있습니다.

## 4. 토큰 전달하기

암호 관리자의 일회성 공유나 Taildrop처럼 기록이 남지 않는 방법을 쓰고, 주소와 토큰을 한 메시지에 넣지 마세요. 전달한 뒤에는 토큰 관리에서 **보관 원본 삭제**를 할 수 있습니다.

## 되돌리기

```powershell
.\scripts\tailscale-mount.ps1 -Port 9443 -Remove -Apply
```

`/quota`만 내리고 다른 경로는 그대로 둡니다. `tailscale serve reset`은 이 PC의 모든 경로를 지우므로 쓰지 마세요. 스크립트가 "변경 결과가 예상과 다릅니다"라고 하면 `tailscale serve status`를 `%LOCALAPPDATA%\QuotaView\backup`에 저장된 이전 설정과 비교해 빠진 경로를 다시 추가합니다.
