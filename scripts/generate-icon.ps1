param(
  [string]$OutDir = (Join-Path $PSScriptRoot "..\build")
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

function New-IconBitmap {
  param([int]$Size)

  $bitmap = New-Object System.Drawing.Bitmap $Size, $Size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $graphics.Clear([System.Drawing.Color]::Transparent)

  $inset = [Math]::Max(1, [Math]::Round($Size * 0.035))
  $radius = [Math]::Max(2, [Math]::Round($Size * 0.22))
  $backgroundPath = New-RoundedRectPath $inset $inset ($Size - $inset * 2) ($Size - $inset * 2) $radius
  $backgroundBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
    (New-Object System.Drawing.Point 0, 0),
    (New-Object System.Drawing.Point $Size, $Size),
    ([System.Drawing.ColorTranslator]::FromHtml("#17142A")),
    ([System.Drawing.ColorTranslator]::FromHtml("#3D2878"))
  )
  $graphics.FillPath($backgroundBrush, $backgroundPath)

  $glowBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(42, 158, 121, 255))
  $graphics.FillEllipse($glowBrush, -$Size * 0.18, -$Size * 0.18, $Size * 0.92, $Size * 0.92)

  $borderPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(120, 190, 166, 255)), ([Math]::Max(1, $Size * 0.018))
  $graphics.DrawPath($borderPen, $backgroundPath)

  $markPen = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml("#F7F3FF")), ([Math]::Max(2.2, $Size * 0.14))
  $markPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $markPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $markPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $points = @(
    (New-Object System.Drawing.PointF ($Size * 0.28), ($Size * 0.72)),
    (New-Object System.Drawing.PointF ($Size * 0.28), ($Size * 0.31)),
    (New-Object System.Drawing.PointF ($Size * 0.50), ($Size * 0.52)),
    (New-Object System.Drawing.PointF ($Size * 0.72), ($Size * 0.31)),
    (New-Object System.Drawing.PointF ($Size * 0.72), ($Size * 0.72))
  )
  $graphics.DrawLines($markPen, [System.Drawing.PointF[]]$points)

  $accentPath = $null
  $accentBrush = $null
  if ($Size -ge 32) {
    $accentPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $accentPath.AddPolygon([System.Drawing.PointF[]]@(
      (New-Object System.Drawing.PointF ($Size * 0.76), ($Size * 0.19)),
      (New-Object System.Drawing.PointF ($Size * 0.88), ($Size * 0.25)),
      (New-Object System.Drawing.PointF ($Size * 0.76), ($Size * 0.31))
    ))
    $accentBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (
      (New-Object System.Drawing.Point ($Size * 0.76), ($Size * 0.19)),
      (New-Object System.Drawing.Point ($Size * 0.88), ($Size * 0.31)),
      ([System.Drawing.ColorTranslator]::FromHtml("#FFB16E")),
      ([System.Drawing.ColorTranslator]::FromHtml("#FF7D6B"))
    )
    $graphics.FillPath($accentBrush, $accentPath)
  }

  $stream = New-Object System.IO.MemoryStream
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $stream.ToArray()

  $stream.Dispose()
  if ($null -ne $accentBrush) { $accentBrush.Dispose() }
  if ($null -ne $accentPath) { $accentPath.Dispose() }
  $markPen.Dispose()
  $borderPen.Dispose()
  $glowBrush.Dispose()
  $backgroundBrush.Dispose()
  $backgroundPath.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()
  return $bytes
}

foreach ($size in $sizes) {
  $pngBuffers += ,(New-IconBitmap $size)
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
[System.IO.File]::WriteAllBytes((Join-Path $OutDir "icon-256.png"), $pngBuffers[-1])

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
Write-Output "Generated $icoPath"
