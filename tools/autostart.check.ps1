#requires -Version 7
# 자동 실행 함수를 임시 폴더와 임시 레지스트리 키로 검사한다. 실제 시작프로그램은 읽지도 바꾸지도 않는다.
$ErrorActionPreference = 'Stop'
$tmp = Join-Path ([IO.Path]::GetTempPath()) "qv-autostart-$PID"; $null = New-Item -ItemType Directory -Force "$tmp\app\scripts"
$env:QUOTA_VIEW_HOME = $tmp
[IO.File]::WriteAllText("$tmp\install.json", (@{ installPath = $tmp } | ConvertTo-Json))
. "$PSScriptRoot\..\scripts\common.ps1"
$QvShortcut = "$tmp\Quota View.lnk"; $QvStartupApproved = "HKCU:\Software\QuotaViewCheck-$PID"
function Assert-True($ok, $name) { if (-not $ok) { throw "실패: $name" }; "통과  $name" }
function Set-Approved([byte]$first) { $null = New-ItemProperty -LiteralPath $QvStartupApproved -Name 'Quota View.lnk' -PropertyType Binary -Value ([byte[]](@($first) + @(0) * 11)) -Force }
try {
    $null = New-Item $QvStartupApproved; $null = New-ItemProperty -LiteralPath $QvStartupApproved -Name 'Other.lnk' -PropertyType Binary -Value ([byte[]](3, 0))
    Assert-True (-not (Test-QvAutostart)) '바로가기가 없으면 꺼짐'
    $refused = try { Set-QvAutostart $true; $false } catch { $true }
    Assert-True ($refused -and -not (Test-Path $QvShortcut)) '설치된 start.ps1이 없으면 켜지 않음'
    [IO.File]::WriteAllText("$tmp\app\scripts\start.ps1", '')
    Set-QvAutostart $true
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($QvShortcut)
    Assert-True ((Test-QvAutostart) -and $link.Arguments.Contains("$tmp\app\scripts\start.ps1") -and $link.Arguments.StartsWith('--headless')) '켜면 설치본을 창 없이 시작하는 바로가기가 생김'
    Set-Approved 2; Assert-True (Test-QvAutostart) 'Windows 설정에서 켜 둔 상태'
    Set-Approved 3; Assert-True (-not (Test-QvAutostart)) 'Windows 설정에서 끄면 꺼짐으로 읽음'
    Save-QvAutostart; Assert-True (-not (Test-QvAutostart)) '업데이트는 Windows 설정에서 끈 것을 되돌리지 않음'
    Set-QvAutostart $true; Assert-True (Test-QvAutostart) '다시 켜면 Windows 설정의 끔도 풀림'
    Set-QvAutostart $false; Assert-True (-not (Test-QvAutostart) -and -not (Test-Path $QvShortcut)) '끄면 바로가기가 없어짐'
    Set-QvAutostart $false; Assert-True (-not (Test-QvAutostart)) '이미 꺼져 있어도 오류가 없음'
    Assert-True ((Get-ItemProperty $QvStartupApproved).'Other.lnk'[0] -eq 3) '다른 프로그램의 설정은 그대로'
} finally {
    Remove-Item -LiteralPath $QvStartupApproved -Force -ErrorAction Ignore
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction Ignore
}
