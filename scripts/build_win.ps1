# P23B: builds the engine (P23A), then the desktop app, then the NSIS installer.
# Run inside an activated Python venv.
param(
    [Parameter(Mandatory = $true)][string]$FfmpegDir,
    [string]$FribidiDll = "",
    [switch]$AllowGplFfmpeg,
    [switch]$Clean
)
$ErrorActionPreference = "Stop"

function Assert-Ok($What) {
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
}

# resolve user paths before changing folder
$Ff = (Resolve-Path -LiteralPath $FfmpegDir).Path
if ($FribidiDll) { $FribidiDll = (Resolve-Path -LiteralPath $FribidiDll).Path }
$Root = Split-Path -Parent $PSScriptRoot

Push-Location $Root
try {
    $EngineArgs = @{
        FfmpegDir      = $Ff
        FribidiDll     = $FribidiDll
        AllowGplFfmpeg = $AllowGplFfmpeg
        Clean          = $Clean
    }
    # throws on any failure, including its own smoke test
    & (Join-Path $PSScriptRoot "build_engine_win.ps1") @EngineArgs

    # electron-builder only warns when the engine folder is missing, so check here
    $EngineExe = Join-Path $Root "dist/engine/engine.exe"
    if (-not (Test-Path -LiteralPath $EngineExe)) { throw "engine not built: $EngineExe" }

    Set-Location (Join-Path $Root "desktop")
    $Version = (Get-Content -LiteralPath "package.json" -Raw | ConvertFrom-Json).version
    if ($Clean) {
        foreach ($d in @("release", "out")) {
            if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force }
        }
    }
    $Setup = Join-Path (Join-Path $Root "desktop/release") "Mantegle-Setup-$Version.exe"
    # never report a stale installer
    if (Test-Path -LiteralPath $Setup) { Remove-Item -LiteralPath $Setup -Force }

    & npm.cmd ci
    Assert-Ok "npm ci"
    & npm.cmd run build
    Assert-Ok "npm run build"
    & npm.cmd run dist:win
    Assert-Ok "electron-builder"

    if (-not (Test-Path -LiteralPath $Setup)) { throw "installer not found: $Setup" }
    $MB = [math]::Round((Get-Item -LiteralPath $Setup).Length / 1MB, 2)
    Write-Host "Installer: $Setup ($MB MB)"
}
finally {
    Pop-Location
}
