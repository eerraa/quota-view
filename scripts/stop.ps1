#requires -Version 7
. "$PSScriptRoot\common.ps1"
Get-QvCollector | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -Confirm:$false }
$p = @(Get-QvProcess)
if (-not $p) { '실행 중이 아닙니다.'; return }
$p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -Confirm:$false }
Remove-Item -LiteralPath (Join-Path $QvData 'service.pid') -Force -ErrorAction Ignore
'중지했습니다.'
