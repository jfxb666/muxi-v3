param(
  [string]$SourceBinDir = ""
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

$candidates = @()
if ($SourceBinDir) { $candidates += $SourceBinDir }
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

# Auto-download official Windows x64 FFmpeg essentials build on fresh machines
$downloadUrls = @(
  "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
  "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip"
)
$zipPath = Join-Path $targetDir "ffmpeg-download.zip"
$extractDir = Join-Path $targetDir "_extract"

try {
  $downloaded = $false
  foreach ($url in $downloadUrls) {
    try {
      Write-Host "Downloading FFmpeg from $url ..."
      curl.exe -L --fail --retry 2 --max-time 600 -o $zipPath $url
      if ((Test-Path $zipPath) -and ((Get-Item $zipPath).Length -gt 10MB)) {
        $downloaded = $true
        break
      }
    } catch {
      Write-Warning $_.Exception.Message
    }
  }
  if (-not $downloaded) {
    throw "Unable to auto-download FFmpeg from all mirrors. Pass -SourceBinDir <path> manually."
  }

  if (Test-Path $extractDir) { Remove-Item -Recurse -Force $extractDir }
  New-Item -ItemType Directory -Force -Path $extractDir | Out-Null
  Write-Host "Extracting FFmpeg..."
  & tar.exe -xf $zipPath -C $extractDir
  if ($LASTEXITCODE -ne 0) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractDir)
  }

  $foundFfmpeg = Get-ChildItem -Path $extractDir -Filter "ffmpeg.exe" -Recurse | Select-Object -First 1
  $foundFfprobe = Get-ChildItem -Path $extractDir -Filter "ffprobe.exe" -Recurse | Select-Object -First 1
  if (-not $foundFfmpeg -or -not $foundFfprobe) {
    throw "Extracted archive does not contain ffmpeg.exe and ffprobe.exe."
  }

  Copy-Item -Force $foundFfmpeg.FullName $ffmpegDst
  Copy-Item -Force $foundFfprobe.FullName $ffprobeDst
  Write-Host "[OK] Auto-installed ffmpeg.exe & ffprobe.exe -> $targetDir" -ForegroundColor Green
} finally {
  if (Test-Path $zipPath) { Remove-Item -Force $zipPath -ErrorAction SilentlyContinue }
  if (Test-Path $extractDir) { Remove-Item -Recurse -Force $extractDir -ErrorAction SilentlyContinue }
}
