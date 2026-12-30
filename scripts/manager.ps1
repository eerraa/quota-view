#requires -Version 7
# 이전 PowerShell 진입점을 계속 지원한다. 관리는 Node의 로컬 웹 UI가 담당한다.
. "$PSScriptRoot\common.ps1"
& (Get-QvNode) (Join-Path $QvApp 'src\manager.mjs') --home $QvHome
