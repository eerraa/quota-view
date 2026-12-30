#requires -Version 7
<#
.SYNOPSIS  서비스와 자동 시작을 제거한다. 먼저 tailscale-mount.ps1 -Remove로 경로를 내린다.
.PARAMETER PurgeData  토큰 해시, 별칭 장부, 전달 파일, 백업까지 지운다. 되돌릴 수 없다.
#>
param([switch]$PurgeData)
. "$PSScriptRoot\common.ps1"
& "$PSScriptRoot\stop.ps1"
if ($PurgeData -and $QvConfig.pythonPath -and (Test-Path -LiteralPath (Join-Path $QvHome 'collector'))) {
    $helper = Join-Path $QvApp 'src\openai_usage.py'
    if (!(Test-Path -LiteralPath $helper)) { $helper = Join-Path $PSScriptRoot '..\src\openai_usage.py' }
    $result = '{"action":"purge"}' | & $QvConfig.pythonPath -I -B $helper $QvHome
    if ($LASTEXITCODE -ne 0 -or $result -ne '{}') { throw '저장된 관리자 키를 제거하지 못했습니다. 관리 창을 닫고 다시 시도하세요.' }
}
Remove-Item -LiteralPath $QvShortcut -Force -ErrorAction Ignore
Remove-Item -LiteralPath $QvManager -Force -ErrorAction Ignore
Set-Location $env:USERPROFILE
foreach ($t in @('app','app.prev','app.next','data','handoff','backup','collector')) {
    $code = $t -in 'app','app.prev','app.next'
    if (!$code -and !$PurgeData) { continue }
    $base = if ($code) { $QvInstall } else { $QvHome }
    $p = Join-Path $base $t
    if (!(Test-Path -LiteralPath $p)) { continue }
    $folder = Get-Item -LiteralPath $p -Force
    if (!$folder.PSIsContainer -or $folder.Parent.FullName -ne $base -or
        ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ((Get-Item -LiteralPath $base).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "삭제 경로를 확인하세요 $p"
    }
    Remove-Item -LiteralPath $folder.FullName -Recurse -Force -Confirm:$false
}
if ($PurgeData) { Remove-Item -LiteralPath $QvInstallFile -Force -ErrorAction Ignore }
if ($PurgeData) { '모두 제거했습니다.' } else { "앱을 제거했습니다. 토큰과 별칭은 $QvHome 에 남아 있습니다." }
