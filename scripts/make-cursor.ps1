# Builds the portal's mouse cursor from the black arrow picture in scripts/assets/cursor-source.jpg:
#   public/cursors/pointer.png      (about 24 px tall, for normal screens)
#   public/cursors/pointer@2x.png   (twice that, for high-density screens)
# The black arrow gets a thin white outline, so it can still be seen on dark panels (black on black would vanish).
# Windows PowerShell, no extra tools needed. It prints the hotspot (the arrow's tip) to use in the CSS in src/index.css.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts/make-cursor.ps1

param(
  [string]$Source = (Join-Path $PSScriptRoot "assets\cursor-source.jpg"),
  [string]$OutDir = (Join-Path $PSScriptRoot "..\public\cursors")
)

Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class CursorMaker {
  const int S = 8; // supersampling: everything is drawn 8x too big and averaged down, for smooth edges

  public static string Run(string src, string dst, int factor) {
    int contentH = 24 * factor;
    // 1. The black shape as a 0..1 mask (1 = black), tidied up so JPEG noise in the white doesn't leave a haze.
    int sw, sh; float[] a;
    using (var bmp = new Bitmap(src)) {
      sw = bmp.Width; sh = bmp.Height; a = new float[sw * sh];
      for (int y = 0; y < sh; y++) for (int x = 0; x < sw; x++) {
        Color c = bmp.GetPixel(x, y);
        float lum = (0.299f * c.R + 0.587f * c.G + 0.114f * c.B) / 255f;
        float v = (1f - lum - 0.1f) / 0.8f;
        a[y * sw + x] = v < 0 ? 0 : (v > 1 ? 1 : v);
      }
    }
    int minX = sw, minY = sh, maxX = -1, maxY = -1;
    for (int y = 0; y < sh; y++) for (int x = 0; x < sw; x++) if (a[y * sw + x] > 0.5f) {
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    double bw = maxX - minX + 1, bh = maxY - minY + 1;

    // 2. Place it on a big canvas, scaled so the arrow is contentH pixels tall (at the final size), with room for the outline.
    double scale = (contentH * S) / bh;
    int outline = (int)Math.Round(1.4 * S * factor);                  // outline thickness, hi-res px
    int padPx = 4 * factor;                                            // padding in final px
    // The size is worked out for the normal-size cursor and then multiplied, so the 2x picture is exactly twice the 1x one.
    int cw = ((int)Math.Ceiling(bw * (24.0 * S / bh) / S) + 8) * factor;
    int ch = (24 + 8) * factor;
    int W = cw * S, H = ch * S;
    float[] f = new float[W * H];
    double ox = padPx * S, oy = padPx * S;
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
      double sx = minX + (x - ox) / scale, sy = minY + (y - oy) / scale;
      if (sx < 0 || sy < 0 || sx >= sw - 1 || sy >= sh - 1) continue;
      int ix = (int)sx, iy = (int)sy; double fx = sx - ix, fy = sy - iy;
      double v = a[iy * sw + ix] * (1 - fx) * (1 - fy) + a[iy * sw + ix + 1] * fx * (1 - fy) + a[(iy + 1) * sw + ix] * (1 - fx) * fy + a[(iy + 1) * sw + ix + 1] * fx * fy;
      f[y * W + x] = (float)v;
    }

    // 3. The outline: the shape grown outwards by `outline` hi-res pixels (max filter, one direction at a time).
    float[] o = new float[W * H], t = new float[W * H];
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
      float m = 0; int x0 = Math.Max(0, x - outline), x1 = Math.Min(W - 1, x + outline);
      for (int k = x0; k <= x1; k++) { float v = f[y * W + k]; if (v > m) m = v; }
      t[y * W + x] = m;
    }
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
      float m = 0; int y0 = Math.Max(0, y - outline), y1 = Math.Min(H - 1, y + outline);
      for (int k = y0; k <= y1; k++) { float v = t[k * W + x]; if (v > m) m = v; }
      o[y * W + x] = m;
    }

    // 4. Average down to the real size and combine: black fill over a white outline.
    var outBmp = new Bitmap(cw, ch, PixelFormat.Format32bppArgb);
    int hx = -1, hy = -1, best = int.MaxValue;
    for (int y = 0; y < ch; y++) for (int x = 0; x < cw; x++) {
      double fs = 0, os = 0;
      for (int j = 0; j < S; j++) for (int i = 0; i < S; i++) { int k = (y * S + j) * W + x * S + i; fs += f[k]; os += o[k]; }
      double F = fs / (S * S), O = os / (S * S); if (O < F) O = F;
      double A = F + O * (1 - F);
      if (A <= 0.003) { outBmp.SetPixel(x, y, Color.FromArgb(0, 0, 0, 0)); continue; }
      int white = (int)Math.Round(((1 - F) * O * 255.0) / A);
      outBmp.SetPixel(x, y, Color.FromArgb((int)Math.Round(A * 255), white, white, white));
      if (F > 0.5 && x + y < best) { best = x + y; hx = x; hy = y; }
    }
    outBmp.Save(dst, ImageFormat.Png);
    outBmp.Dispose();
    return string.Format("{0}x{1} hotspot {2},{3}", cw, ch, hx, hy);
  }
}
"@ -ReferencedAssemblies System.Drawing

New-Item -ItemType Directory -Force $OutDir | Out-Null
$r1 = [CursorMaker]::Run($Source, (Join-Path $OutDir "pointer.png"), 1)
$r2 = [CursorMaker]::Run($Source, (Join-Path $OutDir "pointer@2x.png"), 2)
"pointer.png    : $r1"
"pointer@2x.png : $r2"
