#requires -Version 7
<#
.SYNOPSIS
  HTTPS 포트에 /quota 경로만 추가하거나 제거한다. -Apply가 없으면 실행할 명령만 보여준다.
.DESCRIPTION
  -Access Tailnet  내 tailnet 기기만 접속 (tailscale serve)
  -Access Funnel   인터넷에 공개 (tailscale funnel). -ConfirmPublic 필요
  serve는 그 포트의 Funnel을 끄고, funnel은 그 포트의 다른 경로까지 공개한다. 그래서 이미 쓰는 포트의 공개 상태와 -Access가 다르면 중단한다.
  포트 전체 off나 reset은 다른 경로까지 지우므로 사용하지 않는다.
.EXAMPLE
  .\tailscale-mount.ps1 -Access Tailnet -Port 9443 -Apply
.EXAMPLE
  .\tailscale-mount.ps1 -Port 9443 -Remove -Apply
#>
param(
    [ValidateSet('Tailnet', 'Funnel')][string]$Access,
    [Parameter(Mandatory)][ValidateRange(1, 65535)][int]$Port,
    [switch]$Remove, [switch]$Apply, [switch]$ConfirmPublic,
    [string]$TailscaleExe = 'C:\Program Files\Tailscale\tailscale.exe'
)
. "$PSScriptRoot\common.ps1"
if (-not $Remove -and -not $Access) { throw '-Access Tailnet 또는 -Access Funnel을 지정하세요.' }
if (-not $Remove -and $Access -eq 'Funnel' -and $Port -notin 443, 8443, 10000) { throw 'Funnel은 443, 8443, 10000 포트에서만 됩니다.' }
$proxy = "http://127.0.0.1:$((Get-QvSettings).port)/quota"

function Get-ServeJson {
    $text = (& $TailscaleExe serve status --json) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw 'Tailscale 설정을 읽을 수 없습니다.' }
    $text
}
$before = Get-ServeJson
$cfg = $before | ConvertFrom-Json -AsHashtable
$found = @($cfg.Web.Keys | Where-Object { $_ -and $_.EndsWith(":$Port") })
if ($found.Count -gt 1) { throw ":$Port 의 설정이 여러 개라 중단합니다." }
$hp = $found[0]
if (-not $hp) {
    if ($Remove) { "이미 :$Port 에 /quota가 없습니다."; return }
    if ($cfg.TCP -and $cfg.TCP["$Port"]) { throw ":$Port 를 다른 용도로 쓰고 있어 중단합니다." }
    $name = ((& $TailscaleExe status --json) -join "`n" | ConvertFrom-Json).Self.DNSName
    if (-not $name) { throw '이 PC의 Tailscale 이름을 읽을 수 없습니다.' }
    $hp = "$($name.TrimEnd('.')):$Port"
}
$isPublic = [bool]($cfg.AllowFunnel -and $cfg.AllowFunnel[$hp])
$public = if ($Remove) { $isPublic } else { $Access -eq 'Funnel' }
if ($found -and $isPublic -ne $public) { throw ":$Port 는 이미 $(if ($isPublic) { '인터넷에 공개된' } else { 'tailnet 전용' }) 포트라 중단합니다. 다른 포트를 쓰거나 -Access를 바꾸세요." }
$current = if ($found) { $cfg.Web[$hp].Handlers['/quota'] }
if ($Remove -and -not $current) { "이미 :$Port 에 /quota가 없습니다."; return }
if (-not $Remove -and $current -and $current.Proxy -ne $proxy) { throw "/quota가 이미 다른 대상에 연결되어 있어 중단합니다." }
if (-not $Remove -and $current) { "이미 연결되어 있습니다: https://$hp/quota"; return }
$verb = if ($public) { 'funnel' } else { 'serve' }
$tsArgs = if ($Remove) { @('serve', "--https=$Port", '--set-path=/quota', 'off') } else { @($verb, '--bg', '--yes', "--https=$Port", '--set-path=/quota', $proxy) }

"대상: https://$hp/quota" + $(if ($public) { '  [인터넷에 공개됨]' } else { '  [tailnet 전용]' })
"명령: tailscale $($tsArgs -join ' ')"
if (-not $Apply) { '미리보기입니다. 적용하려면 -Apply를 붙이세요.'; return }
if ($public -and -not $Remove -and -not $ConfirmPublic) { throw '이 경로는 인터넷에 공개됩니다. 동의하면 -ConfirmPublic을 함께 붙이세요.' }

if (-not $Remove) {
    if (-not (Test-QvHealth)) { throw '로컬 서비스가 응답하지 않습니다. start.ps1을 먼저 실행하세요.' }
    # 실제로 들어올 주소로 물어본다. 421이면 아직 허용하지 않은 주소다.
    $code = (Invoke-WebRequest "$proxy/api" -Headers @{ Host = $hp } -SkipHttpErrorCheck -NoProxy -TimeoutSec 5).StatusCode
    if ($code -eq 421) { throw "$QvData\settings.json의 allowedHosts에 `"$hp`"를 추가하고 stop.ps1, start.ps1을 실행한 뒤 다시 시도하세요." }
    if ($code -ne 401) { throw "미인증 요청이 401이 아니라 $code 를 반환해 중단합니다." }
}
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$dir = Join-Path $QvHome 'backup'; $null = New-Item -ItemType Directory -Force $dir
$fb = Join-Path $dir "serve-$stamp-before.json"; $fa = Join-Path $dir "serve-$stamp-after.json"
[IO.File]::WriteAllText($fb, $before)
& $TailscaleExe @tsArgs
$exit = $LASTEXITCODE
[IO.File]::WriteAllText($fa, (Get-ServeJson))
$expected = if ($Remove) { 'absent' } else { $proxy }
& (Get-QvNode) (Join-Path $PSScriptRoot '..\src\serve-diff.mjs') $fb $fa $Port '/quota' $expected $(if ($public) { 'public' } else { 'private' })
if ($exit -ne 0 -or $LASTEXITCODE -ne 0) {
    throw "변경 결과가 예상과 다릅니다. 'tailscale serve status'로 확인하고 docs\guide\remote-access.md의 '되돌리기'를 따르세요. 이전 설정: $fb"
}
"완료. /quota 외의 설정은 그대로입니다. 이전 설정: $fb"
