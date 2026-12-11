# P23A: builds dist/engine/engine.exe (Windows). Run inside an activated venv.
# pyinstaller is a build-only tool: it is installed here and is not in requirements.txt.
param(
    [Parameter(Mandatory = $true)][string]$FfmpegDir,
    [switch]$Clean,
    [string]$FribidiDll = "",
    [switch]$AllowReshapeOnly,
    [switch]$AllowGplFfmpeg
)
$ErrorActionPreference = "Stop"

function Assert-Ok($What) {
    if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
}

# resolve user paths before changing folder
$Ff = (Resolve-Path -LiteralPath $FfmpegDir).Path
if ($FribidiDll) { $FribidiDll = (Resolve-Path -LiteralPath $FribidiDll).Path }
Set-Location (Split-Path -Parent $PSScriptRoot)

& python -c "import sys; sys.exit(0 if sys.prefix != sys.base_prefix else 1)"
Assert-Ok "venv check (activate a virtual environment first)"

$FfmpegExe = Join-Path $Ff "ffmpeg.exe"
$FfprobeExe = Join-Path $Ff "ffprobe.exe"
foreach ($f in @($FfmpegExe, $FfprobeExe)) {
    if (-not (Test-Path -LiteralPath $f)) { throw "missing $f" }
}
$Version = (& $FfmpegExe -hide_banner -version) -join "`n"
Assert-Ok "ffmpeg -version"
if ($Version -match "--enable-nonfree") { throw "this ffmpeg is a nonfree build: it can not be redistributed" }
if ($Version -match "--enable-gpl") {
    if (-not $AllowGplFfmpeg) { throw "this ffmpeg is a GPL build; use an LGPL build" }
    Write-Warning "GPL ffmpeg: for LOCAL testing only, do not distribute this output."
}
$Encoders = (& $FfmpegExe -hide_banner -encoders) -join "`n"
Assert-Ok "ffmpeg -encoders"
if ($Encoders -notmatch "(?m)^\s*V\S{5}\s+(libx264|libopenh264|h264_mf)\s") {
    throw "this ffmpeg has no H.264 encoder the engine can use (libx264, libopenh264 or h264_mf)"
}

if (-not $FribidiDll) {
    foreach ($dir in ($env:PATH -split ";" | Where-Object { $_ })) {
        foreach ($name in @("fribidi.dll", "fribidi-0.dll", "libfribidi-0.dll")) {
            $cand = Join-Path $dir $name
            if (-not $FribidiDll -and (Test-Path -LiteralPath $cand -ErrorAction SilentlyContinue)) {
                $FribidiDll = $cand
            }
        }
    }
}
if (-not $FribidiDll -and -not $AllowReshapeOnly) {
    throw "FriBiDi DLL not found: pass -FribidiDll <path> (or -AllowReshapeOnly to build without raqm)"
}
$env:MT_FRIBIDI_DLL = $FribidiDll

# arabic-reshaper and python-bidi are listed explicitly: requirements.txt does not pin them
& python -m pip install -r requirements.txt arabic-reshaper python-bidi "pyinstaller>=6.1,<7"
Assert-Ok "pip install"

$Dist = Join-Path "dist" "engine"
$Work = Join-Path "build" "engine"
if ($Clean) {
    foreach ($d in @($Dist, $Work)) {
        if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force }
    }
}
$PyiArgs = @("-m", "PyInstaller", "scripts/engine.spec", "--noconfirm", "--distpath", "dist", "--workpath", $Work)
if ($Clean) { $PyiArgs += "--clean" }
& python @PyiArgs
Assert-Ok "PyInstaller"

$Bin = Join-Path $Dist "bin"
New-Item -ItemType Directory -Force -Path $Bin | Out-Null
Copy-Item -LiteralPath $FfmpegExe, $FfprobeExe -Destination $Bin -Force
Get-ChildItem -LiteralPath $Ff -Filter "*.dll" | Copy-Item -Destination $Bin -Force
foreach ($d in @($Ff, (Split-Path -Parent $Ff))) {
    if ($d) {
        Get-ChildItem -LiteralPath $d -File | Where-Object { $_.Name -match "^(LICENSE|COPYING)" } |
            Copy-Item -Destination $Bin -Force
    }
}
Set-Content -LiteralPath (Join-Path $Bin "FFMPEG_BUILD.txt") -Value $Version -Encoding UTF8
Copy-Item -LiteralPath (Join-Path "docs" "THIRD_PARTY_LICENSES.md") -Destination $Dist -Force

$Rows = Get-ChildItem -LiteralPath $Dist | ForEach-Object {
    $sum = (Get-ChildItem -LiteralPath $_.FullName -Recurse -File | Measure-Object Length -Sum).Sum
    [pscustomobject]@{ Name = $_.Name; MB = [math]::Round($sum / 1MB, 2) }
} | Sort-Object MB -Descending
$Total = (Get-ChildItem -LiteralPath $Dist -Recurse -File | Measure-Object Length -Sum).Sum
$Report = ($Rows | Format-Table -AutoSize | Out-String) + ("TOTAL MB: {0}" -f [math]::Round($Total / 1MB, 2))
$Report | Set-Content -LiteralPath (Join-Path "dist" "engine_size_report.txt") -Encoding UTF8
Write-Host $Report

$Smoke = @("scripts/smoke_engine.py", "--exe", (Join-Path $Dist "engine.exe"))
if (-not $AllowReshapeOnly) { $Smoke += "--expect-raqm" }
& python @Smoke
Assert-Ok "smoke test"
Write-Host "Engine ready in $Dist"
