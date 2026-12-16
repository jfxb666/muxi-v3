param(
  [string]$SourceBinDir = "C:\Users\Administrator\Downloads\ffmpeg-install\ffmpeg-9.0.1-essentials_build\bin"
)

$ErrorActionPreference = "Stop"
$targetDir = Join-Path $PSScriptRoot "..\resources\ffmpeg"
New-Item -ItemType Directory -Force -Path $targetDir | Out-Null

$ffmpegDst = Join-Path $targetDir "ffmpeg.exe"
$ffprobeDst = Join-Path $targetDir "ffprobe.exe"

if ((Test-Path $ffmpegDst) -and (Test-Path $ffprobeDst)) {
  Write-Host "[OK] Bundled FFmpeg & FFprobe already present in $targetDir" -ForegroundColor Green
  exit 0
}

$candidates = @($SourceBinDir)
$whereFfmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
if ($whereFfmpeg) {
  $candidates += (Split-Path -Parent $whereFfmpeg)
}

foreach ($dir in $candidates) {
  if ($dir -and (Test-Path (Join-Path $dir "ffmpeg.exe")) -and (Test-Path (Join-Path $dir "ffprobe.exe"))) {
    Copy-Item -Force (Join-Path $dir "ffmpeg.exe") $ffmpegDst
    Copy-Item -Force (Join-Path $dir "ffprobe.exe") $ffprobeDst
    Write-Host "[OK] Copied ffmpeg.exe & ffprobe.exe from $dir -> $targetDir" -ForegroundColor Green
    exit 0
  }
}

throw "Could not find local ffmpeg.exe & ffprobe.exe. Pass -SourceBinDir <path> to setup-ffmpeg.ps1."
