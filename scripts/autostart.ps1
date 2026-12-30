#requires -Version 7
<#
.SYNOPSIS  Windows에 로그인할 때 Quota View를 자동으로 실행할지 보거나 바꾼다. 실행 중인 서비스는 그대로 둔다.
.PARAMETER Action   status(기본), on, off
.PARAMETER Json     관리 화면이 읽는 형식으로 출력한다.
#>
param([ValidateSet('status', 'on', 'off')][string]$Action = 'status', [switch]$Json)
. "$PSScriptRoot\common.ps1"
if ($Action -ne 'status') { Set-QvAutostart ($Action -eq 'on') }
$enabled = Test-QvAutostart
if ($Json) { @{ enabled = $enabled } | ConvertTo-Json -Compress } else { "자동 실행: $(if ($enabled) { '켜짐' } else { '꺼짐' })" }
