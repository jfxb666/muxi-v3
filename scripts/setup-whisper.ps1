$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$whisperRoot = Join-Path $root "resources\whisper"
$binRoot = Join-Path $whisperRoot "bin\Release"
$zipPath = Join-Path $whisperRoot "whisper-bin-x64.zip"
$modelPath = Join-Path $whisperRoot "ggml-base.bin"
$cliPath = Join-Path $binRoot "whisper-cli.exe"

$binUrl = "https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip"
$binSha256 = "6BA69E3482D7826214F90A6A9C84CA07782AEC1E1D0C6A7C30C994FD5D816CCB"
$modelUrls = if ($env:CI -eq "true") {
  @(
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
    "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin?download=true"
  )
} else {
  @(
    "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin?download=true",
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin"
  )
}
$modelSha256 = "60ED5BC3DD14EEA856493D334349B405782DDCAF0028D4B5DF4088345FBA2EFE"

New-Item -ItemType Directory -Force -Path $whisperRoot | Out-Null

function Test-Sha256 {
  param([string]$Path, [string]$Expected)
  if (-not (Test-Path -LiteralPath $Path)) { return $false }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($Path)
  try {
    $hash = $sha.ComputeHash($stream)
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
  $hex = ($hash | ForEach-Object { $_.ToString("x2") }) -join ""
  return $hex -ieq $Expected.ToLowerInvariant()
}

if (-not (Test-Path -LiteralPath $cliPath)) {
  if (-not (Test-Sha256 -Path $zipPath -Expected $binSha256)) {
    Write-Host "Downloading whisper.cpp Windows x64 build..."
    curl.exe -L --fail --retry 3 -o $zipPath $binUrl
  }
  if (-not (Test-Sha256 -Path $zipPath -Expected $binSha256)) {
    throw "whisper.cpp 压缩包 SHA-256 校验失败: $zipPath"
  }
  Write-Host "Extracting whisper.cpp..."
  $binExtractDir = Join-Path $whisperRoot "bin"
  if (Test-Path $binExtractDir) { Remove-Item -Recurse -Force $binExtractDir }
  New-Item -ItemType Directory -Force -Path $binExtractDir | Out-Null
  & tar.exe -xf $zipPath -C $binExtractDir
  if ($LASTEXITCODE -ne 0) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $binExtractDir)
  }
}

if (-not (Test-Sha256 -Path $modelPath -Expected $modelSha256)) {
  $downloaded = $false
  foreach ($url in $modelUrls) {
    try {
      Write-Host "Downloading ggml-base model from $url ..."
      curl.exe -L --fail --retry 2 --max-time 300 -o $modelPath $url
      if (Test-Sha256 -Path $modelPath -Expected $modelSha256) {
        $downloaded = $true
        break
      }
    } catch {
      Write-Warning $_.Exception.Message
    }
  }
  if (-not $downloaded -or -not (Test-Sha256 -Path $modelPath -Expected $modelSha256)) {
    throw "ggml-base 模型 SHA-256 校验失败: $modelPath"
  }
}

if (-not (Test-Path -LiteralPath $cliPath)) {
  throw "whisper-cli.exe 未找到: $cliPath"
}

Write-Host "Local ASR ready:"
Write-Host "  CLI:   $cliPath"
Write-Host "  Model: $modelPath"
