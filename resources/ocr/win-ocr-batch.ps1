param(
  [Parameter(Mandatory = $true)]
  [string]$InputJson,
  [Parameter(Mandatory = $true)]
  [string]$OutputJson
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRt($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

$zhEngine = $null
$enEngine = $null
foreach ($tag in @("zh-Hans-CN", "zh-Hans", "zh-CN")) {
  try {
    $lang = New-Object Windows.Globalization.Language($tag)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
      $zhEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
      if ($null -ne $zhEngine) { break }
    }
  } catch {}
}
foreach ($tag in @("en-US", "en-GB", "en")) {
  try {
    $lang = New-Object Windows.Globalization.Language($tag)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
      $enEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
      if ($null -ne $enEngine) { break }
    }
  } catch {}
}
$engine = if ($null -ne $zhEngine) { $zhEngine } elseif ($null -ne $enEngine) { $enEngine } else { [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if ($null -eq $engine) {
  [System.IO.File]::WriteAllText($OutputJson, '{"available":false,"items":[]}', (New-Object System.Text.UTF8Encoding($false)))
  exit 0
}

function Normalize-OcrText([string]$rawText) {
  if ([string]::IsNullOrWhiteSpace($rawText)) { return "" }
  $t = ($rawText -replace '\s+', ' ').Trim()
  # Remove spaces between CJK characters while preserving spaces between Latin/English words
  $t = [regex]::Replace($t, '(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])', '')
  return $t
}

$raw = [System.IO.File]::ReadAllText($InputJson, [System.Text.Encoding]::UTF8)
$parsed = ConvertFrom-Json $raw
$items = @($parsed)
$results = New-Object System.Collections.Generic.List[object]

foreach ($item in $items) {
  if ($null -eq $item) { continue }
  $imgPath = [string]$item.path
  if (-not (Test-Path -LiteralPath $imgPath)) { continue }
  $stream = $null
  $bitmap = $null
  try {
    $file = Await-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
    $stream = Await-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocrRes = Await-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $text = Normalize-OcrText ($ocrRes.Text)
    # If zh engine returned Latin-heavy or empty text and en engine exists, retry with en engine for higher accuracy
    if ($null -ne $enEngine -and $engine -ne $enEngine) {
      $hasCjk = $text -match '[\u4e00-\u9fff]'
      if (-not $hasCjk) {
        $enRes = Await-WinRt ($enEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $enText = Normalize-OcrText ($enRes.Text)
        if ($enText.Length -ge $text.Length) { $text = $enText }
      }
    }
    if ($text.Length -gt 0) {
      $results.Add([ordered]@{
        ep   = [int]$item.ep
        sec  = [double]$item.sec
        text = $text
      })
    }
  } catch {
    # Skip corrupt frame
  } finally {
    if ($null -ne $bitmap) { $bitmap.Dispose() }
    if ($null -ne $stream) { $stream.Dispose() }
  }
}

$payload = [ordered]@{
  available = $true
  language  = $engine.RecognizerLanguage.LanguageTag
  items     = $results
}
$jsonOut = $payload | ConvertTo-Json -Depth 5 -Compress
[System.IO.File]::WriteAllText($OutputJson, $jsonOut, (New-Object System.Text.UTF8Encoding($false)))
