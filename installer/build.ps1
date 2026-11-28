# Build: app (electron-builder) -> installer (Inno Setup 6)
# Run from project root: npm run installer
# Set server address in electron\config.json before building.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host '==> Installing dependencies' -ForegroundColor Cyan
npm install
if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }

Write-Host '==> Building app (dist\win-unpacked)' -ForegroundColor Cyan
npx electron-builder --win --dir
if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }

$candidates = @(
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
)
$iscc = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) {
    throw 'ISCC.exe not found. Install Inno Setup 6 from https://jrsoftware.org/isdl.php'
}

Write-Host '==> Building installer (dist\installer)' -ForegroundColor Cyan
& $iscc "$root\installer\installer.iss"
if ($LASTEXITCODE -ne 0) { throw 'Inno Setup failed' }

Write-Host "Done: $root\dist\installer" -ForegroundColor Green
