# 다른 스크립트가 불러 쓰는 공통 함수.
$ErrorActionPreference = 'Stop'
$QvHome = if ($env:QUOTA_VIEW_HOME) { $env:QUOTA_VIEW_HOME } else { Join-Path $env:LOCALAPPDATA 'QuotaView' }
# 설치 위치와 CPA 위치. install.ps1이 저장한다.
$QvInstallFile = Join-Path $QvHome 'install.json'
$QvConfig = if (Test-Path -LiteralPath $QvInstallFile) { Get-Content -LiteralPath $QvInstallFile -Raw -Encoding UTF8 | ConvertFrom-Json }
$QvInstall = if ($QvConfig.installPath) { [string]$QvConfig.installPath } else { Join-Path $env:LOCALAPPDATA 'Programs\QuotaView' }
$QvCpa = [string]$QvConfig.cpaPath
$QvApp = Join-Path $QvInstall 'app'
$QvData = Join-Path $QvHome 'data'
$QvServer = Join-Path $QvApp 'src\server.mjs'
$QvCollector = Join-Path $QvApp 'src\collector.py'
$QvManager = Join-Path ([Environment]::GetFolderPath('Programs')) 'Quota View 토큰 관리.lnk'

function Get-QvCollector {
    Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($QvCollector, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
}
$QvShortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'Quota View.lnk'
# Windows 설정의 시작프로그램에서 끄면 바로가기는 그대로 두고 여기에 적는다. 첫 바이트가 홀수이면 꺼진 것이다.
$QvStartupApproved = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'

function Test-QvAutostart {
    if (-not (Test-Path -LiteralPath $QvShortcut)) { return $false }
    $state = (Get-ItemProperty -LiteralPath $QvStartupApproved -ErrorAction Ignore).(Split-Path $QvShortcut -Leaf)
    -not ($state -and ($state[0] -band 1))
}

function Save-QvAutostart {
    $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($QvShortcut)
    $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\conhost.exe'
    $lnk.Arguments = "--headless `"$((Get-Process -Id $PID).Path)`" -NoProfile -ExecutionPolicy Bypass -File `"$QvApp\scripts\start.ps1`""
    $lnk.WorkingDirectory = $QvHome
    $lnk.WindowStyle = 7
    $lnk.Save()
}

function Set-QvAutostart([bool]$On) {
    if (-not $On) { Remove-Item -LiteralPath $QvShortcut -Force -ErrorAction Ignore; return }
    if (-not (Test-Path -LiteralPath "$QvApp\scripts\start.ps1")) { throw '설치되지 않았습니다. scripts\install.ps1을 먼저 실행하세요.' }
    Save-QvAutostart
    Remove-ItemProperty -LiteralPath $QvStartupApproved -Name (Split-Path $QvShortcut -Leaf) -ErrorAction Ignore
}

function Get-QvNode {
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (-not $node) { throw 'node.exe를 찾을 수 없습니다. Node.js 24 이상이 필요합니다.' }
    if ([int]((& $node --version).TrimStart('v').Split('.')[0]) -lt 24) { throw 'Node.js 24 이상이 필요합니다.' }
    $node
}

function Get-QvSettings {
    $s = @{ port = 18320 }
    $file = Join-Path $QvData 'settings.json'
    if (Test-Path -LiteralPath $file) {
        $j = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($j.port) { $s.port = [int]$j.port }
    }
    $s
}

# PID 재사용에 속지 않도록 명령줄에 이 설치의 server.mjs가 있는 node만 고른다.
function Get-QvProcess {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($QvServer, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
}

function Test-QvHealth {
    try { [bool](Invoke-RestMethod -Uri "http://127.0.0.1:$((Get-QvSettings).port)/quota/healthz" -TimeoutSec 3 -NoProxy:$true).ok }
    catch { $false }
}

# 상속을 끊고 현재 사용자와 SYSTEM만 접근하게 한다.
function Set-QvPrivateAcl([string]$Path) {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $Path /inheritance:r /grant:r "*${me}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "ACL 설정 실패: $Path" }
}
