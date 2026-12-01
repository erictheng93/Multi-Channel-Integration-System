<#
.SYNOPSIS
    Disable new WebSocket connections and WebSocket broadcasts using an admin session.
.EXAMPLE
    .\scripts\emergency-rollback.ps1 -RollbackLevel emergency -ApiBaseUrl https://api.example.com
    Set ADMIN_EMAIL and ADMIN_PASSWORD to the administrator's credentials.
#>
[CmdletBinding()]
param(
    [ValidateSet('status', 'safe', 'partial', 'emergency')]
    [string]$RollbackLevel = 'status',
    [uri]$ApiBaseUrl = $env:API_BASE,
    [string]$AdminEmail = $env:ADMIN_EMAIL,
    [string]$AdminPassword = $env:ADMIN_PASSWORD
)

$ErrorActionPreference = 'Stop'
if ($RollbackLevel -in @('safe', 'partial')) {
    throw 'Percentage-based routing is unsupported. To disable new WebSocket connections globally, specify -RollbackLevel emergency.'
}
if (-not $ApiBaseUrl -or -not $ApiBaseUrl.IsAbsoluteUri -or
    ($ApiBaseUrl.Scheme -ne 'https' -and -not ($ApiBaseUrl.IsLoopback -and $ApiBaseUrl.Scheme -eq 'http'))) {
    throw 'Set -ApiBaseUrl or API_BASE to the HTTPS API origin (HTTP is allowed on loopback).'
}
if (-not $AdminEmail -or -not $AdminPassword) {
    throw 'Set ADMIN_EMAIL and ADMIN_PASSWORD or supply -AdminEmail and -AdminPassword.'
}

$api = $ApiBaseUrl.GetLeftPart([System.UriPartial]::Authority)
$login = @{ email = $AdminEmail; password = $AdminPassword } | ConvertTo-Json
$null = Invoke-RestMethod "$api/api/auth/login" -Method Post -Body $login -ContentType 'application/json' -SessionVariable session -MaximumRedirection 0
$statusUri = "$api/api/websocket/migration-status"
$status = Invoke-RestMethod $statusUri -WebSession $session -MaximumRedirection 0
if ($status.status -ne 'ok' -or $status.websocketEnabled -isnot [bool]) {
    throw 'Could not read WebSocket migration status.'
}
if ($RollbackLevel -eq 'status') {
    Write-Output "WebSocket enabled: $($status.websocketEnabled). Recorded rollout: $($status.rolloutPercentage)%. Use -RollbackLevel emergency to disable globally."
    return
}
if (-not $status.websocketEnabled -and $status.rolloutPercentage -eq 0) {
    Write-Output 'WebSocket is already disabled and rollout is recorded as 0%.'
    return
}
if ((Read-Host "Disable new WebSocket connections and broadcasts on $api? Type YES to confirm") -cne 'YES') {
    Write-Output 'Cancelled.'
    return
}

$csrf = $session.Cookies.GetCookies([uri]"$api/api/websocket/migration-config")['mcis_csrf']
if (-not $csrf) { throw 'Login did not issue a CSRF cookie.' }
$headers = @{ 'X-CSRF-Token' = $csrf.Value }
$body = @{ enableWebSocket = $false; confirmDisable = $true; rolloutPercentage = 0 } | ConvertTo-Json
$null = Invoke-RestMethod "$api/api/websocket/migration-config" -Method Post -Body $body -ContentType 'application/json' -Headers $headers -WebSession $session -MaximumRedirection 0
$status = Invoke-RestMethod $statusUri -WebSession $session -MaximumRedirection 0
if ($status.status -ne 'ok' -or $status.websocketEnabled -isnot [bool] -or $status.websocketEnabled -or $status.rolloutPercentage -ne 0) {
    throw 'Update was submitted but the status endpoint has not confirmed the requested configuration.'
}
Write-Output 'Verified WebSocket disablement in the API configuration. Existing sockets can remain connected.'
