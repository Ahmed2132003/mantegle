# P23B: silent install to a temp dir, engine smoke, app start, silent uninstall. Exit 0 = pass.
# Run with the Python used for the build (it runs scripts/smoke_engine.py).
param(
    [Parameter(Mandatory = $true)][string]$Installer,
    [switch]$SkipAppStart
)
$ErrorActionPreference = "Stop"

$Setup = (Resolve-Path -LiteralPath $Installer).Path
$Leaf = "mantegle_smoke_" + [guid]::NewGuid().ToString("N")
$Dir = Join-Path ([System.IO.Path]::GetTempPath()) $Leaf
$script:App = $null
$Code = 1
$Started = $false

function Get-SmokeEngine {
    Get-Process -Name "engine" -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "*$Leaf*" }
}

function Stop-SmokeApp {
    if ($script:App -and -not $script:App.HasExited) {
        & taskkill.exe /PID $script:App.Id /T /F | Out-Null
    }
    Get-SmokeEngine | Stop-Process -Force -ErrorAction SilentlyContinue
    if ($script:App) { Start-Sleep -Seconds 2 }
    $script:App = $null
}

function Uninstall-Smoke {
    $un = Get-ChildItem -LiteralPath $Dir -Filter "Uninstall*.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if (-not $un) { throw "no uninstaller in $Dir (check Settings > Apps for a leftover Mantegle)" }
    # _?= makes the uninstaller run synchronously; it must be last and unquoted
    $p = Start-Process -FilePath $un.FullName -ArgumentList "/S /currentuser _?=$Dir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "uninstall failed (exit $($p.ExitCode))" }
}

try {
    # installing over a real installation would replace it, and the cleanup would then remove it
    $Keys = @(
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
        "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
        "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
    )
    $Existing = Get-ItemProperty -Path $Keys -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like "Mantegle*" }
    if ($Existing) { throw "Mantegle is already installed: uninstall it or use a clean machine" }

    # /D= must be last and unquoted (NSIS), even if the path has spaces
    $Started = $true
    $p = Start-Process -FilePath $Setup -ArgumentList "/S /D=$Dir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "install failed (exit $($p.ExitCode))" }

    $EngineExe = Join-Path $Dir "resources/engine/engine.exe"
    if (-not (Test-Path -LiteralPath $EngineExe)) { throw "missing $EngineExe" }
    Write-Host "install: ok"

    & python (Join-Path $PSScriptRoot "smoke_engine.py") --exe $EngineExe
    if ($LASTEXITCODE -ne 0) { throw "engine smoke failed (exit $LASTEXITCODE)" }

    if (-not $SkipAppStart) {
        $script:App = Start-Process -FilePath (Join-Path $Dir "Mantegle.exe") -PassThru
        Start-Sleep -Seconds 5
        if ($script:App.HasExited) { throw "the app exited (code $($script:App.ExitCode))" }
        if (-not (Get-SmokeEngine)) { throw "the app did not start its bundled engine" }
        Write-Host "app start: ok"
        Stop-SmokeApp
    }

    Uninstall-Smoke
    $Started = $false
    if (Test-Path -LiteralPath $EngineExe) { throw "uninstall left the engine behind" }
    Write-Host "uninstall: ok"
    $Code = 0
}
catch {
    Write-Host "INSTALLER SMOKE FAIL: $_"
}
finally {
    try {
        Stop-SmokeApp
        if ($Started) { Uninstall-Smoke }
    }
    catch {
        Write-Host "cleanup: $_"
    }
    if (Test-Path -LiteralPath $Dir) {
        Remove-Item -LiteralPath $Dir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
if ($Code -eq 0) { Write-Host "INSTALLER SMOKE PASS" }
exit $Code
