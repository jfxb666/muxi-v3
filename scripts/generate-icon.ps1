param(
  [string]$OutDir = (Join-Path $PSScriptRoot "..\build"),
  [string]$SourceImage = (Join-Path $PSScriptRoot "..\build\icon-source.jpg"),
  [string]$RendererAssetPng = (Join-Path $PSScriptRoot "..\src\renderer\src\assets\muxi-app-icon.png")
)

Add-Type -AssemblyName System.Drawing

$sizes = @(16, 32, 48, 64, 128, 256)
$pngBuffers = @()

function New-RoundedRectPath {
  param(
    [float]$X,
    [float]$Y,
    [float]$Width,
    [float]$Height,
    [float]$Radius
  )
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $diameter = $Radius * 2
  $path.AddArc($X, $Y, $diameter, $diameter, 180, 90)
  $path.AddArc($X + $Width - $diameter, $Y, $diameter, $diameter, 270, 90)
  $path.AddArc($X + $Width - $diameter, $Y + $Height - $diameter, $diameter, $diameter, 0, 90)
  $path.AddArc($X, $Y + $Height - $diameter, $diameter, $diameter, 90, 90)
  $path.CloseFigure()
  return $path
}

if (-not (Test-Path -LiteralPath $SourceImage)) {
  throw "Missing bespoke icon source image: $SourceImage"
}

$srcBitmap = [System.Drawing.Image]::FromFile($SourceImage)

function New-SquircleIconPng {
  param([int]$Size)

  $bitmap = New-Object System.Drawing.Bitmap $Size, $Size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $graphics.Clear([System.Drawing.Color]::Transparent)

  $inset = [Math]::Max(0.5, [Math]::Round($Size * 0.03))
  $drawSize = $Size - ($inset * 2)
  $radius = [Math]::Max(2, [Math]::Round($drawSize * 0.23))
  $clipPath = New-RoundedRectPath $inset $inset $drawSize $drawSize $radius

  $graphics.SetClip($clipPath)
  # Center-crop square from source image to guarantee crisp aspect ratio
  $minDim = [Math]::Min($srcBitmap.Width, $srcBitmap.Height)
  $srcX = [int](($srcBitmap.Width - $minDim) / 2)
  $srcY = [int](($srcBitmap.Height - $minDim) / 2)
  $srcRect = New-Object System.Drawing.Rectangle $srcX, $srcY, $minDim, $minDim
  $dstRect = New-Object System.Drawing.RectangleF $inset, $inset, $drawSize, $drawSize
  $graphics.DrawImage($srcBitmap, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
  $graphics.ResetClip()

  # Subtle Apple Liquid Glass specular rim
  $rimWidth = [Math]::Max(1.0, $Size * 0.014)
  $rimPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(95, 255, 255, 255)), $rimWidth
  $graphics.DrawPath($rimPen, $clipPath)

  $stream = New-Object System.IO.MemoryStream
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $stream.ToArray()

  $stream.Dispose()
  $rimPen.Dispose()
  $clipPath.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()
  return $bytes
}

foreach ($size in $sizes) {
  $pngBuffers += ,(New-SquircleIconPng $size)
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
[System.IO.File]::WriteAllBytes((Join-Path $OutDir "icon-256.png"), $pngBuffers[-1])

$rendererDir = Split-Path -Parent $RendererAssetPng
New-Item -ItemType Directory -Force -Path $rendererDir | Out-Null
[System.IO.File]::WriteAllBytes($RendererAssetPng, $pngBuffers[-1])

$icoPath = Join-Path $OutDir "icon.ico"
$stream = [System.IO.File]::Open($icoPath, [System.IO.FileMode]::Create)
$writer = New-Object System.IO.BinaryWriter $stream
$writer.Write([UInt16]0)
$writer.Write([UInt16]1)
$writer.Write([UInt16]$sizes.Count)

$offset = 6 + 16 * $sizes.Count
for ($index = 0; $index -lt $sizes.Count; $index++) {
  $size = $sizes[$index]
  $bytes = $pngBuffers[$index]
  $writer.Write([byte]$(if ($size -ge 256) { 0 } else { $size }))
  $writer.Write([byte]$(if ($size -ge 256) { 0 } else { $size }))
  $writer.Write([byte]0)
  $writer.Write([byte]0)
  $writer.Write([UInt16]1)
  $writer.Write([UInt16]32)
  $writer.Write([UInt32]$bytes.Length)
  $writer.Write([UInt32]$offset)
  $offset += $bytes.Length
}

foreach ($bytes in $pngBuffers) {
  $writer.Write([byte[]]$bytes)
}

$writer.Dispose()
$stream.Dispose()
$srcBitmap.Dispose()
Write-Output "Generated bespoke Nano Banana squircle icon: $icoPath & $RendererAssetPng"
