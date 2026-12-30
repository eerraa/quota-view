#requires -Version 7
# tailscale-mount.ps1을 가짜 CLI로 검사한다. 실제 Tailscale 설정과 실행 중인 서비스는 건드리지 않는다. 임시 데이터로 서버를 따로 띄운다.
$ErrorActionPreference = 'Stop'
$tmp = Join-Path ([IO.Path]::GetTempPath()) "qv-ts-$PID"; $null = New-Item -ItemType Directory -Force $tmp
$env:QUOTA_VIEW_HOME = $tmp; $env:FAKE_TS_STATE = "$tmp\state.json"
$port = 18399; $null = New-Item -ItemType Directory "$tmp\data"
function Start-Fake([string[]]$hosts) {
    if ($script:server) { Stop-Process -Id $script:server.Id -Force; $script:server.WaitForExit() }
    [IO.File]::WriteAllText("$tmp\data\settings.json", (@{ port = $port; allowedHosts = $hosts } | ConvertTo-Json))
    $env:QUOTA_VIEW_DATA = "$tmp\data"
    $script:server = Start-Process node -ArgumentList "`"$PSScriptRoot\..\src\server.mjs`"" -PassThru -WindowStyle Hidden
    foreach ($i in 1..50) { try { $null = Invoke-RestMethod "http://127.0.0.1:$port/quota/healthz" -NoProxy; return } catch { Start-Sleep -Milliseconds 100 } }
    throw '임시 서버 시작 실패'
}
$fake = "$tmp\ts.cmd"; [IO.File]::WriteAllText($fake, "@node `"$PSScriptRoot\fake-tailscale.mjs`" %*`r`n")
$mount = Join-Path $PSScriptRoot '..\scripts\tailscale-mount.ps1'
$v1 = @{ '/v1' = @{ Proxy = 'http://127.0.0.1:8317/v1' } }
$orig = @{ TCP = @{ '443' = @{ HTTPS = $true }; '9443' = @{ HTTPS = $true }; '10000' = @{ HTTPS = $true } }
    Web = @{ 'h.ts.net:443' = @{ Handlers = @{ '/' = @{ Proxy = 'http://127.0.0.1:1' } } }; 'h.ts.net:9443' = @{ Handlers = $v1 }; 'h.ts.net:10000' = @{ Handlers = $v1 } }
    AllowFunnel = @{ 'h.ts.net:443' = $true; 'h.ts.net:10000' = $true } } | ConvertTo-Json -Depth 9
function Reset-Fake { [IO.File]::WriteAllText($env:FAKE_TS_STATE, $orig); Remove-Item "$($env:FAKE_TS_STATE).calls" -ErrorAction Ignore }
function Read-Fake { [IO.File]::ReadAllText($env:FAKE_TS_STATE) | ConvertFrom-Json -AsHashtable }
function Assert-True($ok, $name) { if (-not $ok) { throw "실패: $name" }; "통과  $name" }
function Test-Throws([scriptblock]$b) { try { $null = & $b 2>&1; $false } catch { $true } }
try {
    Start-Fake @()
    Reset-Fake; $null = & $mount -Access Tailnet -Port 9443 -TailscaleExe $fake; $null = & $mount -Access Funnel -Port 10000 -TailscaleExe $fake
    Assert-True (-not (Test-Path "$($env:FAKE_TS_STATE).calls")) '-Apply가 없으면 아무 명령도 실행하지 않음'
    Assert-True (Test-Throws { & $mount -Access Funnel -Port 10000 -Apply -TailscaleExe $fake }) '-ConfirmPublic 없이는 공개 경로를 거부함'
    Assert-True (-not (Test-Path "$($env:FAKE_TS_STATE).calls")) '거부 시 명령을 실행하지 않음'
    Assert-True (Test-Throws { & $mount -Access Tailnet -Port 9443 -Apply -TailscaleExe $fake }) 'allowedHosts에 없는 주소는 거부함'
    Start-Fake 'h.ts.net:9443', 'h.ts.net:10000', 'h.ts.net:8443'
    Assert-True (Test-Throws { & $mount -Access Tailnet -Port 10000 -Apply -TailscaleExe $fake }) '공개 포트에 serve를 쓰지 않음 (기존 Funnel 보호)'
    Assert-True (Test-Throws { & $mount -Access Funnel -Port 9443 -Apply -ConfirmPublic -TailscaleExe $fake }) 'Funnel이 안 되는 포트를 거부함'
    Assert-True (-not (Test-Path "$($env:FAKE_TS_STATE).calls")) '거부한 경우 모두 명령을 실행하지 않음'
    foreach ($t in @(@('Tailnet', 9443, $false), @('Funnel', 10000, $true))) {
        Reset-Fake; $null = & $mount -Access $t[0] -Port $t[1] -Apply -ConfirmPublic:$t[2] -TailscaleExe $fake
        $c = Read-Fake; $hp = "h.ts.net:$($t[1])"
        Assert-True ($c.Web[$hp].Handlers['/quota'].Proxy -eq "http://127.0.0.1:$port/quota" -and $c.Web[$hp].Handlers['/v1'] -and $c.AllowFunnel['h.ts.net:10000'] -and [bool]$c.AllowFunnel[$hp] -eq $t[2]) "$($t[0]) 추가: /v1과 Funnel 상태 유지"
        $null = & $mount -Port $t[1] -Remove -Apply -TailscaleExe $fake
        $c = Read-Fake
        Assert-True (-not $c.Web[$hp].Handlers['/quota'] -and $c.Web[$hp].Handlers['/v1'] -and $c.AllowFunnel['h.ts.net:10000']) "$($t[0]) 제거: 원래 설정으로 복귀"
    }
    foreach ($t in @(@('Tailnet', $false), @('Funnel', $true))) {
        Reset-Fake; $null = & $mount -Access $t[0] -Port 8443 -Apply -ConfirmPublic:$t[1] -TailscaleExe $fake
        $c = Read-Fake
        Assert-True ($c.Web['h.ts.net:8443'].Handlers['/quota'] -and [bool]$c.AllowFunnel['h.ts.net:8443'] -eq $t[1]) "$($t[0]): 쓰지 않던 포트에 추가"
        $null = & $mount -Port 8443 -Remove -Apply -TailscaleExe $fake
        Assert-True (-not (Read-Fake).Web['h.ts.net:8443']) "$($t[0]): 제거하면 포트도 정리됨"
    }
    Reset-Fake; $env:FAKE_TS_BREAK = '1'
    Assert-True (Test-Throws { & $mount -Access Funnel -Port 10000 -Apply -ConfirmPublic -TailscaleExe $fake }) 'Funnel이 꺼지면 실패로 보고함'
} finally {
    if ($server) { Stop-Process -Id $server.Id -Force; $server.WaitForExit() }
    Remove-Item Env:FAKE_TS_BREAK, Env:FAKE_TS_STATE, Env:QUOTA_VIEW_HOME, Env:QUOTA_VIEW_DATA -ErrorAction Ignore
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction Ignore
}
