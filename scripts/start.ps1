#requires -Version 7
# 서비스를 창 없이 시작한다. 이미 실행 중이면 그대로 둔다.
. "$PSScriptRoot\common.ps1"
if (-not (Test-Path -LiteralPath $QvServer)) { throw '설치되지 않았습니다. scripts\install.ps1을 먼저 실행하세요.' }
if (-not $QvCpa) { throw 'EasyCLIProxyAPI 위치가 없습니다. scripts\install.ps1 -CpaPath <폴더>로 설치하세요.' }
function Start-QvCollector {
    if (Get-QvCollector) { return }
    $python = $QvConfig.pythonPath
    if (!$python) { $python = (Get-Command python.exe -ErrorAction Stop).Source }
    $job = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    $argsLine = '"{0}" -I -B "{1}" --home "{2}"' -f $python, $QvCollector, $QvHome
    $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $argsLine; CurrentDirectory = $QvHome; ProcessStartupInformation = $job }
    if ($res.ReturnValue -ne 0) { throw "CPA 수집기 시작 실패 ($($res.ReturnValue))" }
}
if (Get-QvProcess) { if (Test-QvHealth) { Start-QvCollector; '이미 실행 중입니다.'; return } else { throw '프로세스는 있지만 응답이 없습니다. scripts\stop.ps1 실행 후 다시 시작하세요.' } }

$s = Get-QvSettings
$node = Get-QvNode
# Get-NetTCPConnection은 모듈을 불러오느라 0.5초 넘게 걸려 재시작이 길어진다.
if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $s.port) { throw "포트 $($s.port)을 다른 프로그램이 사용 중입니다." }

# Web server cannot read the ECPA config or modify the collector snapshot.
$nodeArgs = @('--permission', "--allow-fs-read=$QvApp", "--allow-fs-read=$QvData", "--allow-fs-read=$QvHome\collector\quota.json", "--allow-fs-read=$QvHome\collector\usage.json", "--allow-fs-read=$QvHome\collector\activity.json", "--allow-fs-write=$QvData", $QvServer)
$command = (@($node) + $nodeArgs | ForEach-Object { '"' + $_ + '"' }) -join ' '

# WMI로 만들면 호출한 터미널이나 앱이 닫혀도 계속 실행된다.
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{
    ShowWindow = [uint16]0
    EnvironmentVariables = [string[]]@("QUOTA_VIEW_DATA=$QvData", "SystemRoot=$env:SystemRoot", "TEMP=$env:TEMP", "USERPROFILE=$env:USERPROFILE")
}
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $command; CurrentDirectory = $QvApp; ProcessStartupInformation = $startup }
if ($r.ReturnValue -ne 0) { throw "시작 실패 (코드 $($r.ReturnValue))" }
foreach ($i in 1..30) { if (Test-QvHealth) { Start-QvCollector; "실행 중: http://127.0.0.1:$($s.port)/quota (PID $($r.ProcessId))"; return }; Start-Sleep -Milliseconds 200 }
throw "시작했지만 응답이 없습니다. 로그: $QvData\logs\service.log"
