# Cuts the white background out of the pictures in public/vector and writes small transparent PNGs to public/illustrations,
# which the student portal uses (see src/lib/illustrations.ts). Windows PowerShell, no extra tools needed.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts/make-illustrations.ps1 -SrcDir public/vector -OutDir public/illustrations
# To add a picture: put it in public/vector, add its file name and a short name to the map below, then add the name to src/lib/illustrations.ts.
param([string]$SrcDir, [string]$OutDir, [int]$Size = 600)

Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class Cutout {
  // Resize to size x size (keeping the picture square), then make the white background around the artwork transparent.
  public static void Run(string src, string dst, int size) {
    using (var original = new Bitmap(src))
    using (var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb)) {
      using (var g = Graphics.FromImage(bmp)) {
        g.Clear(Color.Transparent);
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.SmoothingMode = SmoothingMode.HighQuality;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        using (var ia = new ImageAttributes()) { ia.SetWrapMode(WrapMode.TileFlipXY); g.DrawImage(original, new Rectangle(0, 0, size, size), 0, 0, original.Width, original.Height, GraphicsUnit.Pixel, ia); }
      }
      var rect = new Rectangle(0, 0, size, size);
      var data = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
      int stride = data.Stride;
      byte[] px = new byte[stride * size];
      Marshal.Copy(data.Scan0, px, 0, px.Length);

      // Already has a transparent border (a PNG with its own transparency)? Then there is nothing to cut out.
      bool alreadyClear = Image.IsAlphaPixelFormat(original.PixelFormat) && original.GetPixel(0, 0).A < 250;
      // A picture without transparency is fully opaque, whatever the resizing did at its very edge.
      if (!alreadyClear) for (int k = 3; k < px.Length; k += 4) px[k] = 255;
      if (!alreadyClear) {
        // Background = light, neutral pixels connected to the picture's edge. (Pure white, and the faint grey backdrop shapes.)
        Func<int, int, bool> isBg = (x, y) => {
          int i = y * stride + x * 4;
          int b = px[i], gr = px[i + 1], r = px[i + 2];
          int mn = Math.Min(r, Math.Min(gr, b)), mx = Math.Max(r, Math.Max(gr, b));
          return mn >= 246 && (mx - mn) <= 8;
        };
        bool[] bg = new bool[size * size];
        var q = new Queue<int>();
        Action<int, int> seed = (x, y) => { int k = y * size + x; if (!bg[k] && isBg(x, y)) { bg[k] = true; q.Enqueue(k); } };
        for (int x = 0; x < size; x++) { seed(x, 0); seed(x, size - 1); }
        for (int y = 0; y < size; y++) { seed(0, y); seed(size - 1, y); }
        int[] dx = { 1, -1, 0, 0 }, dy = { 0, 0, 1, -1 };
        while (q.Count > 0) {
          int k = q.Dequeue(); int cx = k % size, cy = k / size;
          for (int d = 0; d < 4; d++) {
            int nx = cx + dx[d], ny = cy + dy[d];
            if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
            int nk = ny * size + nx;
            if (!bg[nk] && isBg(nx, ny)) { bg[nk] = true; q.Enqueue(nk); }
          }
        }
        // Distance (in steps) of every non-background pixel from the background, up to 2.
        int[] near = new int[size * size];
        var q2 = new Queue<int>();
        for (int k = 0; k < bg.Length; k++) if (bg[k]) { near[k] = 0; q2.Enqueue(k); } else near[k] = 99;
        while (q2.Count > 0) {
          int k = q2.Dequeue(); if (near[k] >= 2) continue; int cx = k % size, cy = k / size;
          for (int d = 0; d < 4; d++) {
            int nx = cx + dx[d], ny = cy + dy[d];
            if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
            int nk = ny * size + nx;
            if (near[nk] > near[k] + 1) { near[nk] = near[k] + 1; q2.Enqueue(nk); }
          }
        }
        for (int y = 0; y < size; y++) for (int x = 0; x < size; x++) {
          int k = y * size + x, i = y * stride + x * 4;
          if (bg[k]) { px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 0; continue; }
          if (near[k] <= 2) {
            // The soft edge between the artwork and the white: work out how much of the pixel is artwork, and take the white out of its colour.
            double b = px[i], gr = px[i + 1], r = px[i + 2];
            double a = Math.Max(255 - r, Math.Max(255 - gr, 255 - b)) / 255.0;
            if (a < 0.03) { px[i + 3] = 0; continue; }
            if (a > 1) a = 1;
            Func<double, byte> unmix = c => (byte)Math.Max(0, Math.Min(255, (c - 255 * (1 - a)) / a));
            px[i] = unmix(b); px[i + 1] = unmix(gr); px[i + 2] = unmix(r); px[i + 3] = (byte)Math.Round(a * 255);
          }
        }
      }
      for (int i = 0; i < px.Length; i += 4) {
        if (px[i + 3] == 0) continue;
        for (int c = 0; c < 3; c++) px[i + c] = (byte)Math.Min(255, ((px[i + c] + 4) / 8) * 8);
        px[i + 3] = (byte)Math.Min(255, ((px[i + 3] + 8) / 16) * 16);
      }
      Marshal.Copy(px, 0, data.Scan0, px.Length);
      bmp.UnlockBits(data);
      bmp.Save(dst, ImageFormat.Png);
    }
  }
}
"@ -ReferencedAssemblies System.Drawing

$map = [ordered]@{
  "College entrance exam Customizable Disproportionate Illustrations _ Cuate Style.png" = "exam";
  "Content Customizable Disproportionate Illustrations _ Cuate Style.jpg" = "content";
  "Data Customizable Disproportionate Illustrations _ Cuate Style.jpg" = "data";
  "Data report concept illustration _ Premium Vector.jpg" = "report";
  "Grades Customizable Disproportionate Illustrations _ Cuate Style.jpg" = "grades";
  "Investor presentation Customizable Disproportionate Illustrations _ Cuate Style.jpg" = "investor";
  "Knowledge Customizable Disproportionate Illustrations _ Cuate Style.jpg" = "knowledge";
  "Presentation concept illustration _ Premium Vector.jpg" = "presentation";
}
New-Item -ItemType Directory -Force $OutDir | Out-Null
foreach ($k in $map.Keys) {
  $src = Join-Path $SrcDir $k
  $dst = Join-Path $OutDir ($map[$k] + ".png")
  [Cutout]::Run($src, $dst, $Size)
  "{0} -> {1}  ({2} KB)" -f $map[$k], $dst, [math]::Round((Get-Item $dst).Length / 1KB)
}
