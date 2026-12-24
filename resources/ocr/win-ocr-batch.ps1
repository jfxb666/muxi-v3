param(
  [Parameter(Mandatory = $true)]
  [string]$InputJson,
  [Parameter(Mandatory = $true)]
  [string]$OutputJson,
  [Parameter(Mandatory = $false)]
  [string]$LanguageMode = "auto"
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

$availableLangObjects = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages)
$availableTags = @($availableLangObjects | ForEach-Object { $_.LanguageTag })

$zhEngine = $null
$latinEngine = $null
$latinLangTag = ""

foreach ($tag in @("zh-Hans-CN", "zh-Hans", "zh-CN", "zh-Hant-TW", "zh-Hant-HK")) {
  try {
    $lang = New-Object Windows.Globalization.Language($tag)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
      $zhEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
      if ($null -ne $zhEngine) { break }
    }
  } catch {}
}

foreach ($tag in @("es-ES", "es-MX", "es-US", "es", "en-US", "en-GB", "en", "pt-BR", "pt-PT", "pt", "fr-FR", "fr", "de-DE", "de", "it-IT", "id-ID")) {
  try {
    $lang = New-Object Windows.Globalization.Language($tag)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
      $latinEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
      if ($null -ne $latinEngine) {
        $latinLangTag = $latinEngine.RecognizerLanguage.LanguageTag
        break
      }
    }
  } catch {}
}

if ($LanguageMode -eq "latin" -and $null -ne $latinEngine) {
  $engine = $latinEngine
} elseif ($LanguageMode -eq "zh" -and $null -ne $zhEngine) {
  $engine = $zhEngine
} elseif ($null -ne $zhEngine) {
  $engine = $zhEngine
} elseif ($null -ne $latinEngine) {
  $engine = $latinEngine
} else {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}

if ($null -eq $engine) {
  $emptyPayload = [ordered]@{
    available          = $false
    language           = ""
    latinLanguage      = ""
    hasLatinEngine     = $false
    availableLanguages = $availableTags
    items              = @()
  }
  [System.IO.File]::WriteAllText($OutputJson, ($emptyPayload | ConvertTo-Json -Depth 5 -Compress), (New-Object System.Text.UTF8Encoding($false)))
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

    # In auto mode, retry with Latin engine when output is empty OR Latin letters outnumber CJK noise
    if ($LanguageMode -eq "auto" -and $null -ne $latinEngine -and $engine -ne $latinEngine) {
      $cjkCount = [regex]::Matches($text, '[\u4e00-\u9fff]').Count
      $latinCount = [regex]::Matches($text, '[A-Za-z\u00C0-\u024F]').Count
      if ($cjkCount -eq 0 -or $latinCount -gt ($cjkCount * 2)) {
        $latRes = Await-WinRt ($latinEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $latText = Normalize-OcrText ($latRes.Text)
        if ($latText.Length -ge 2) { $text = $latText }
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
  available          = $true
  language           = $engine.RecognizerLanguage.LanguageTag
  latinLanguage      = $latinLangTag
  hasLatinEngine     = ($null -ne $latinEngine)
  availableLanguages = $availableTags
  items              = $results
}
$jsonOut = $payload | ConvertTo-Json -Depth 5 -Compress
[System.IO.File]::WriteAllText($OutputJson, $jsonOut, (New-Object System.Text.UTF8Encoding($false)))
