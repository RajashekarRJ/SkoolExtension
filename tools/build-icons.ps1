Add-Type -AssemblyName System.Drawing
$iconDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../extension/icons'))
New-Item -ItemType Directory -Path $iconDirectory -Force | Out-Null
$master = New-Object Drawing.Bitmap 512,512
$canvas = [Drawing.Graphics]::FromImage($master)
$canvas.Clear([Drawing.Color]::Transparent)
$canvas.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
$canvas.ScaleTransform(4,4)
$tile = New-Object Drawing.Drawing2D.GraphicsPath
$tile.AddArc(4,4,56,56,180,90)
$tile.AddArc(68,4,56,56,270,90)
$tile.AddArc(68,68,56,56,0,90)
$tile.AddArc(4,68,56,56,90,90)
$tile.CloseFigure()
$gradient = New-Object Drawing.Drawing2D.LinearGradientBrush ([Drawing.Point]::new(0,0)),([Drawing.Point]::new(128,128)),([Drawing.ColorTranslator]::FromHtml('#3d62ff')),([Drawing.ColorTranslator]::FromHtml('#1832a0'))
$canvas.FillPath($gradient,$tile)
$ring = New-Object Drawing.Drawing2D.GraphicsPath
$ring.AddBezier(95,45,87,28,61,25,45,37)
$ring.AddBezier(45,37,25,52,27,79,44,92)
$ring.AddBezier(44,92,61,105,85,100,96,83)
$white = New-Object Drawing.Pen ([Drawing.Color]::White),10
$white.StartCap = $white.EndCap = [Drawing.Drawing2D.LineCap]::Round
$canvas.DrawPath($white,$ring)
$white.Width = 8
$white.LineJoin = [Drawing.Drawing2D.LineJoin]::Round
$canvas.DrawLines($white,[Drawing.Point[]]@([Drawing.Point]::new(78,43),[Drawing.Point]::new(97,45),[Drawing.Point]::new(98,26)))
$mint = New-Object Drawing.Pen ([Drawing.ColorTranslator]::FromHtml('#63f5ce')),9
$mint.StartCap = $mint.EndCap = [Drawing.Drawing2D.LineCap]::Round
$mint.LineJoin = [Drawing.Drawing2D.LineJoin]::Round
$canvas.DrawLines($mint,[Drawing.Point[]]@([Drawing.Point]::new(46,64),[Drawing.Point]::new(59,77),[Drawing.Point]::new(82,55)))
foreach ($size in 16,32,48,128) {
  $output = New-Object Drawing.Bitmap $size,$size
  $renderer = [Drawing.Graphics]::FromImage($output)
  $renderer.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $renderer.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $renderer.DrawImage($master,0,0,$size,$size)
  $output.Save((Join-Path $iconDirectory "icon-$size.png"),[Drawing.Imaging.ImageFormat]::Png)
  $renderer.Dispose()
  $output.Dispose()
}
$mint.Dispose()
$white.Dispose()
$ring.Dispose()
$gradient.Dispose()
$tile.Dispose()
$canvas.Dispose()
$master.Dispose()
