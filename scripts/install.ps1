#requires -Version 7
<#
.SYNOPSIS  현재 사용자용으로 설치하거나 업데이트하고 시작한다. 관리자 권한이 필요 없다.
.PARAMETER CpaPath   EasyCLIProxyAPI 폴더. 처음 설치할 때 필요하고 이후에는 저장된 값을 쓴다.
.PARAMETER InstallPath   실행 파일 폴더. 기본값은 %LOCALAPPDATA%\Programs\QuotaView. 처음 설치할 때만 정한다.
#>
param([string]$CpaPath, [string]$InstallPath)
. "$PSScriptRoot\common.ps1"

$source = Split-Path $PSScriptRoot -Parent
$node = Get-QvNode
$python = (Get-Command python.exe -ErrorAction Stop).Source
& $python -I -B -c 'import tomllib'
if ($LASTEXITCODE -ne 0) { throw '메인 PC에는 Python 3.11 이상이 필요합니다.' }
if ($CpaPath) {
    $CpaPath = (Resolve-Path -LiteralPath $CpaPath).ProviderPath.TrimEnd('\')
    if (-not (Test-Path -LiteralPath (Join-Path $CpaPath 'cpa-core\cli-proxy-api.exe'))) { throw "EasyCLIProxyAPI 폴더가 아닙니다: $CpaPath" }
} elseif ($QvCpa) { $CpaPath = $QvCpa } else { throw 'EasyCLIProxyAPI 폴더를 -CpaPath로 지정하세요.' }
if ($InstallPath) {
    if (-not [IO.Path]::IsPathFullyQualified($InstallPath)) { throw '-InstallPath에는 전체 경로를 쓰세요.' }
    $InstallPath = [IO.Path]::GetFullPath($InstallPath).TrimEnd('\')
    if ($QvConfig.installPath -and $InstallPath -ne $QvInstall) { throw "이미 $QvInstall 에 설치되어 있습니다. 옮기려면 먼저 uninstall.ps1을 실행하세요." }
} else { $InstallPath = $QvInstall }
# 아래에서 폴더 권한을 바꾸므로 다른 파일이 있는 폴더는 거부한다.
if (Get-ChildItem -LiteralPath $InstallPath -Force -ErrorAction Ignore | Where-Object Name -NotMatch '^app(\.prev|\.next|-backup-.+)?$') { throw "다른 파일이 있는 폴더에는 설치할 수 없습니다: $InstallPath" }
$null = New-Item -ItemType Directory -Force $QvHome
Set-QvPrivateAcl $QvHome
[IO.File]::WriteAllText($QvInstallFile, ([ordered]@{ cpaPath = $CpaPath; installPath = $InstallPath; pythonPath = $python; pwshPath = (Get-Process -Id $PID).Path } | ConvertTo-Json))
. "$PSScriptRoot\common.ps1"
# 실행 폴더에는 빌드에 필요한 코드만 두고 사용자 데이터와 권한을 분리한다.
$null = New-Item -ItemType Directory -Force -Path $QvInstall
if ((Get-Item -LiteralPath $QvInstall).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '설치 경로는 실제 폴더여야 합니다.' }
Set-QvPrivateAcl $QvInstall
foreach ($d in 'data', 'handoff', 'backup', 'collector') { $null = New-Item -ItemType Directory -Force (Join-Path $QvHome $d) }

# 서비스가 멈춘 동안 T3 Code가 조회하면 다음 조회까지 오류가 남는다. 미리 할 수 있는 일은 멈추기 전에 끝낸다.
$manager = (New-Object -ComObject WScript.Shell).CreateShortcut($QvManager)
$manager.TargetPath = Join-Path $env:SystemRoot 'System32\conhost.exe'
$manager.Arguments = '--headless "{0}" "{1}" --home "{2}"' -f $node,(Join-Path $QvApp 'src\manager.mjs'),$QvHome
$manager.WindowStyle = 7
$manager.WorkingDirectory = $QvHome
$manager.Save()

# 켜고 끄는 것은 관리 화면과 autostart.ps1이 맡는다. 여기서는 PowerShell이나 설치 위치가 바뀐 것만 맞춘다.
if (Test-Path -LiteralPath $QvShortcut) { Save-QvAutostart }
if ((Resolve-Path $source).Path -ne $QvApp) {
    # 새 버전을 옆에 완성한 뒤 바꾸고, 직전 버전은 app.prev로 남긴다.
    $next = "$QvApp.next"; $prev = "$QvApp.prev"
    if (Test-Path -LiteralPath $next) { throw "설치 준비 폴더가 이미 있습니다. 확인하세요 $next" }
    $null = New-Item -ItemType Directory $next
    foreach ($d in 'src', 'public', 'scripts') {
        $null = New-Item -ItemType Directory -Path (Join-Path $next $d)
        Get-ChildItem -LiteralPath (Join-Path $source $d) -File |
            Where-Object { $_.Extension -in '.mjs','.py','.ps1','.html','.css','.js','.svg' } |
            Copy-Item -Destination (Join-Path $next $d)
    }
    & "$PSScriptRoot\stop.ps1"

    if (Test-Path -LiteralPath $QvApp) {
        if (Test-Path -LiteralPath $prev) {
            Move-Item -LiteralPath $prev -Destination (Join-Path $QvInstall ("app-backup-" + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')))
        }
        Rename-Item -LiteralPath $QvApp -NewName 'app.prev'
    }
    Rename-Item -LiteralPath $next -NewName 'app'
}

# 처음 설치할 때만 이 PC용 조회자를 만든다. 다른 기기는 토큰 관리 화면에서 추가한다. 업데이트는 기존 토큰을 유지한다.
if (-not (Test-Path -LiteralPath (Join-Path $QvData 'viewers.json'))) {
    $env:QUOTA_VIEW_HOME = $QvHome
    $admin = Join-Path $QvApp 'src\admin.mjs'
    & $node $admin issue MAIN-PC
    if ($LASTEXITCODE -ne 0) { throw '토큰 발급 실패' }
}

& (Join-Path $QvApp 'scripts\start.ps1')
