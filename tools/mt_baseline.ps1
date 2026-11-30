<#
.SYNOPSIS
  Records the real baseline of Mantegle into docs/BASELINE.md (Windows PowerShell 5.1 or PowerShell 7).
.DESCRIPTION
  Runs `python montage.py --selftest`, keeps the full output and the exit code (failures are recorded, never hidden),
  records Python / Pillow / RAQM / ffmpeg versions (an unavailable tool is reported as such), then runs
  tools/mt_reqs.py to write requirements.txt and requirements-dev.txt.
  It never modifies product code or golden files.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools/mt_baseline.ps1
  powershell -ExecutionPolicy Bypass -File tools/mt_baseline.ps1 -Out $env:TEMP\baseline2.md -NoRequirements
#>
[CmdletBinding()]
param(
    [string]$Python = "",
    [string]$Out = "",
    [switch]$NoRequirements
)

$ErrorActionPreference = "Continue"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $Out) { $Out = Join-Path $Root "docs/BASELINE.md" }
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$env:PYTHONIOENCODING = "utf-8"
$fence = '```'

function Invoke-Native([string]$Exe, [string[]]$Arguments) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $lines = @()
    $code = -1
    try {
        $lines = @(& $Exe @Arguments 2>&1 | ForEach-Object { "$_" })
        $code = $LASTEXITCODE
    } catch {
        $lines = @("$_")
        $code = -1
    } finally {
        $ErrorActionPreference = $prev
    }
    return @{ Lines = $lines; Code = $code }
}

# ---- python -------------------------------------------------------------------------------
$py = $Python
if (-not $py) {
    foreach ($n in @("python", "python3", "py")) {
        $c = Get-Command $n -ErrorAction SilentlyContinue
        if ($c) { $py = $c.Source; break }
    }
}
if (-not $py) {
    Write-Host "[!] Python was not found on PATH. Install Python 3.9+ or pass -Python <path>."
    exit 1
}

$probe = @'
import sys, platform
print("python=" + sys.version.split()[0] + " (" + platform.python_implementation() + ", " + platform.platform() + ")")
try:
    import PIL
    from PIL import features
    print("pillow=" + PIL.__version__)
    print("raqm=" + str(features.check("raqm")))
    print("raqm_version=" + str(features.version("raqm")))
    print("fribidi=" + str(features.check("fribidi")) + " harfbuzz=" + str(features.check("harfbuzz")))
except Exception as e:
    print("pillow=NOT AVAILABLE (" + type(e).__name__ + ": " + str(e) + ")")
    print("raqm=unknown (Pillow not available)")
'@
$info = @{}
$probeRes = $null
try {
    $probeRes = @($probe | & $py - 2>&1 | ForEach-Object { "$_" })
} catch {
    $probeRes = @("python=NOT USABLE ($_)")
}
foreach ($l in $probeRes) {
    $i = $l.IndexOf("=")
    if ($i -gt 0) { $info[$l.Substring(0, $i)] = $l.Substring($i + 1) }
}
function Get-Info([string]$k) { if ($info.ContainsKey($k)) { return $info[$k] } else { return "unknown" } }

# ---- ffmpeg (same lookup order as mt.common._find_tool) ---------------------------------------
$ffmpeg = $null
$c = Get-Command ffmpeg -ErrorAction SilentlyContinue
if ($c) { $ffmpeg = $c.Source }
if (-not $ffmpeg) {
    foreach ($cand in @("ffmpeg.exe", "ffmpeg", "ffmpeg/bin/ffmpeg.exe", "ffmpeg/bin/ffmpeg", "bin/ffmpeg.exe", "bin/ffmpeg")) {
        $p = Join-Path $Root $cand
        if (Test-Path -LiteralPath $p -PathType Leaf) { $ffmpeg = $p; break }
    }
}
if ($ffmpeg) {
    $fv = Invoke-Native $ffmpeg @("-version")
    $ffmpegLine = if ($fv.Lines.Count -gt 0) { $fv.Lines[0] } else { "(no output)" }
    $ffmpegPath = $ffmpeg
} else {
    $ffmpegLine = "NOT FOUND (not on PATH, not in the repo folder, ffmpeg/bin or bin)"
    $ffmpegPath = "-"
}

# ---- git (informational) ---------------------------------------------------------------------
$gitHead = "unknown"
$gitBranch = "unknown"
if (Get-Command git -ErrorAction SilentlyContinue) {
    $h = Invoke-Native "git" @("-C", $Root, "rev-parse", "--short", "HEAD")
    if ($h.Code -eq 0 -and $h.Lines.Count -gt 0) { $gitHead = $h.Lines[0] }
    $b = Invoke-Native "git" @("-C", $Root, "rev-parse", "--abbrev-ref", "HEAD")
    if ($b.Code -eq 0 -and $b.Lines.Count -gt 0) { $gitBranch = $b.Lines[0] }
}

# ---- selftest ---------------------------------------------------------------------------------
Write-Host "Running: python montage.py --selftest  (this can take a while)"
$t0 = Get-Date
Push-Location $Root
try {
    $st = Invoke-Native $py @("montage.py", "--selftest")
} finally {
    Pop-Location
}
$secs = [int]((Get-Date) - $t0).TotalSeconds
$checkLines = @($st.Lines | Where-Object { $_ -match '\b(PASS|FAIL|SKIP|SKIPPED|WARN|WARNING|ERROR)\b' })
$nPass = @($checkLines | Where-Object { $_ -match '\bPASS\b' }).Count
$nFail = @($checkLines | Where-Object { $_ -match '\b(FAIL|ERROR)\b' }).Count

# ---- requirements -----------------------------------------------------------------------------
$reqNote = "skipped (-NoRequirements)"
if (-not $NoRequirements) {
    $rq = Invoke-Native $py @((Join-Path $Root "tools/mt_reqs.py"), "--root", $Root)
    $reqNote = "tools/mt_reqs.py exit code " + $rq.Code + " (requirements.txt, requirements-dev.txt)"
    if ($rq.Code -ne 0) { Write-Host ("[!] mt_reqs.py failed:`n" + ($rq.Lines -join "`n")) }
}

# ---- markdown ---------------------------------------------------------------------------------
$md = New-Object System.Collections.Generic.List[string]
$md.Add("# Baseline")
$md.Add("")
$md.Add("Generated by ``tools/mt_baseline.ps1``. A failing check is a recorded fact of the baseline, not an error of this script.")
$md.Add("")
$md.Add("Recorded: " + (Get-Date -Format "yyyy-MM-dd HH:mm") + " | git " + $gitBranch + " @ " + $gitHead)
$md.Add("")
$md.Add("## Environment")
$md.Add("")
$md.Add("| Item | Value |")
$md.Add("| --- | --- |")
$md.Add("| Python | " + (Get-Info "python") + " |")
$md.Add("| Python executable | " + $py + " |")
$md.Add("| Pillow | " + (Get-Info "pillow") + " |")
$md.Add("| Pillow RAQM | " + (Get-Info "raqm") + " |")
$md.Add("| RAQM library version | " + (Get-Info "raqm_version") + " |")
$md.Add("| FriBiDi / HarfBuzz | " + (Get-Info "fribidi") + " |")
$md.Add("| ffmpeg | " + $ffmpegLine + " |")
$md.Add("| ffmpeg path | " + $ffmpegPath + " |")
$md.Add("| PowerShell | " + $PSVersionTable.PSVersion.ToString() + " |")
$md.Add("")
$md.Add("## Selftest")
$md.Add("")
$md.Add("Command: ``python montage.py --selftest`` | exit code: **" + $st.Code + "** | duration: " + $secs + " s | PASS lines: " + $nPass + " | FAIL/ERROR lines: " + $nFail)
$md.Add("")
$md.Add("### Per-check lines (PASS / FAIL / SKIP / WARN / ERROR)")
$md.Add("")
$md.Add($fence)
if ($checkLines.Count -eq 0) { $md.Add("(no PASS/FAIL lines were found in the output - see the raw output below)") }
foreach ($l in $checkLines) { $md.Add($l) }
$md.Add($fence)
$md.Add("")
$md.Add("### Raw output")
$md.Add("")
$md.Add($fence)
foreach ($l in $st.Lines) { $md.Add($l) }
$md.Add($fence)
$md.Add("")
$md.Add("## Requirements")
$md.Add("")
$md.Add($reqNote)
$md.Add("")

$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
[System.IO.File]::WriteAllText($Out, (($md -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("Wrote " + $Out)
Write-Host ("selftest exit code " + $st.Code + " | PASS " + $nPass + " | FAIL/ERROR " + $nFail)
exit 0
