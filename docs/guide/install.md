# 설치

## 필요한 것

- Windows와 PowerShell 7
- Node.js 24 이상, Python 3.11 이상
- 같은 PC에서 `127.0.0.1:8317`로 실행 중인 EasyCLIProxyAPI(CPA, 관리 API v8). 구독 계정은 여기에 로그인되어 있어야 합니다.
- CPA 플러그인은 필요 없습니다.

관리자 권한은 필요 없습니다. 한 대에만 설치하고, 다른 기기에서는 [원격 접속](remote-access.md)으로 봅니다.

## 처음 설치

저장소를 받은 폴더에서 실행합니다.

```powershell
.\scripts\install.ps1 -CpaPath 'C:\path\to\EasyCLIProxyAPI'
```

실행 파일은 `%LOCALAPPDATA%\Programs\QuotaView`에 복사됩니다. 다른 곳에 두려면 처음 설치할 때 `-InstallPath 'D:\Apps\QuotaView'`를 붙입니다. 새 폴더나 빈 폴더를 지정하세요.

설치가 끝나면 서비스가 시작되고 이 PC용 토큰 `MAIN-PC`가 만들어집니다. [사용법](usage.md)으로 넘어가세요.

## 업데이트

새 코드를 받은 뒤 다시 실행합니다. 경로는 기억하므로 옵션이 필요 없고 토큰, 권한, 로그인도 그대로입니다.

```powershell
.\scripts\install.ps1
```

직전 버전은 설치 폴더의 `app.prev`에 남습니다. 새 버전이 잘 되면 지워도 됩니다. 되돌리려면 다음을 실행합니다.

```powershell
. .\scripts\common.ps1; .\scripts\stop.ps1
if (!(Test-Path "$QvApp.prev")) { throw '직전 버전이 없습니다' }
Rename-Item $QvApp app.bad; Rename-Item "$QvApp.prev" app
& "$QvApp\scripts\start.ps1"
```

## 시작, 중지, 자동 시작

```powershell
.\scripts\start.ps1
.\scripts\stop.ps1
.\scripts\autostart.ps1        # 자동 실행 상태 보기
.\scripts\autostart.ps1 on     # Windows에 로그인할 때 창 없이 시작
.\scripts\autostart.ps1 off    # 자동 실행만 끄기
```

자동 실행은 처음에 꺼져 있습니다. 관리 화면 아래쪽의 **Windows에 로그인하면 자동으로 실행**에서도 켜고 끌 수 있습니다. 꺼도 실행 중인 서비스는 계속됩니다. Windows 설정의 시작프로그램에서 바꾼 것도 함께 반영됩니다.

 서비스가 비정상 종료되면 저절로 다시 켜지지 않으므로 `start.ps1`을 실행하세요.

## 설정 바꾸기

`%LOCALAPPDATA%\QuotaView\data\settings.json`을 만들고 바꿀 항목만 적습니다. 저장한 뒤 `stop.ps1`, `start.ps1`을 실행합니다.

```json
{
  "labels": { "claude-01": "메인 계정" },
  "allowedHosts": ["my-pc.example.ts.net:9443"]
}
```

| 항목 | 기본값 | 뜻 |
|---|---|---|
| `labels` | 없음 | 계정의 화면 이름. 40자까지 보입니다. 토큰을 받은 사람에게 그대로 보이므로 이메일이나 실명은 넣지 마세요. 왼쪽 ID는 `.\scripts\token.ps1 accounts`로 확인합니다 |
| `allowedHosts` | 없음 | [원격 접속](remote-access.md)에 쓸 주소 |
| `port` | `18320` | 서비스 포트 |
| `thresholds.freshMinutes` | `30` | 이 시간이 지난 값을 "오래된 값"으로 표시. 한동안 요청이 없는 계정은 2시간마다 조회하므로 130분보다 짧아지지 않습니다 |

## 제거

원격 접속을 설정했다면 [그 경로부터 내립니다](remote-access.md#되돌리기). 프로그램만 제거하면 Windows에 저장한 OpenAI 관리자 키도 남습니다. 보관하지 않으려면 토큰 관리 화면에서 먼저 삭제하세요. `-PurgeData`를 쓰면 이 설치에서 저장한 관리자 키도 제거됩니다. OpenAI에서 발급한 키 자체는 계속 유효합니다.

```powershell
.\scripts\uninstall.ps1               # 프로그램만 제거. 토큰과 계정 번호는 보존
.\scripts\uninstall.ps1 -PurgeData    # 모두 제거. 되돌릴 수 없음
```
