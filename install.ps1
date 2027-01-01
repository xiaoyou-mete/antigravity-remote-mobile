$ErrorActionPreference = 'Stop'

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$SrcDir = Join-Path $ScriptDir 'plugin'
$HomeDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$DestDir = Join-Path (Join-Path (Join-Path (Join-Path $HomeDir '.gemini') 'config') 'plugins') 'lan-remote'

if (-not (Test-Path -LiteralPath (Join-Path $SrcDir 'plugin.json'))) {
    throw "Plugin source not found: $SrcDir"
}

New-Item -ItemType Directory -Path $DestDir -Force | Out-Null

# Remove existing top-level items except .data so upgrades stay clean without losing state.
Get-ChildItem -LiteralPath $DestDir -Force | Where-Object { $_.Name -ne '.data' } | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Recurse -Force
}

# Copy plugin contents except .data and macOS metadata files.
Get-ChildItem -LiteralPath $SrcDir -Force | Where-Object {
    $_.Name -ne '.data' -and $_.Name -ne '.DS_Store' -and -not $_.Name.StartsWith('._')
} | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $DestDir -Recurse -Force
}

Write-Host "Installed Antigravity LAN Remote plugin to: $DestDir"
Write-Host "Next: open Antigravity Desktop App -> Plugins -> Installed -> LAN Remote, enable it, then open the LAN Remote panel from the right auxiliary pane (+) menu."
