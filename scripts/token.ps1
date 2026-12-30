#requires -Version 7
# 조회 토큰 관리. 예: token.ps1 list / token.ps1 issue Work-Mac / token.ps1 copy Work-Mac
. "$PSScriptRoot\common.ps1"
if ($args.Count -ge 2 -and $args[0] -eq 'copy') {
    if ($args[1] -notmatch '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$') { throw '조회자 이름이 올바르지 않습니다.' }
    $file = Join-Path $QvHome "handoff\$($args[1]).token.txt"
    if (-not (Test-Path -LiteralPath $file)) { throw '전달 파일이 없습니다. issue로 새로 발급하세요.' }
    # 클립보드 기록(Win+V)과 클라우드 동기화에서 제외한다.
    Add-Type -AssemblyName System.Windows.Forms
    $d = [Windows.Forms.DataObject]::new()
    $d.SetText([IO.File]::ReadAllText($file).Trim())
    foreach ($f in 'ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard') {
        $d.SetData($f, [IO.MemoryStream]::new([BitConverter]::GetBytes([int]0)))
    }
    [Windows.Forms.Clipboard]::SetDataObject($d, $true)
    "$($args[1]) 토큰을 클립보드에 복사했습니다. 붙여넣은 뒤 다른 내용을 복사해 덮어쓰세요."
    return
}
$env:QUOTA_VIEW_HOME = $QvHome
# 따옴표 없는 a,b는 PowerShell이 배열로 바꾸므로 다시 합친다.
$flat = @($args | ForEach-Object { if ($_ -is [array]) { $_ -join ',' } else { [string]$_ } })
& (Get-QvNode) (Join-Path $QvApp 'src\admin.mjs') @flat
exit $LASTEXITCODE
