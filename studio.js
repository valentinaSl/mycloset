// Client-side image compression, boutique card framing, and local background-removal fallback

const STUDIO_BG_TOP = '#FAF7F3';
const STUDIO_BG_BOT = '#F2EBE2';

function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const str = String(reader.result || '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function base64ToBlob(base64, mimeType = 'image/png') {
  const byteChars = atob(base64);
  const byteNumbers = new Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) {
    byteNumbers[i] = byteChars.charCodeAt(i);
  }
  return new Blob([new Uint8Array(byteNumbers)], { type: mimeType });
}

// Resize & compress raw camera photo for fast AI upload
export async function compressPhoto(file, maxDim = 1024, quality = 0.86) {
  const img = await loadImageFromBlob(file);
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w > maxDim || h > maxDim) {
    if (w >= h) {
      h = Math.round((h * maxDim) / w);
      w = maxDim;
    } else {
      w = Math.round((w * maxDim) / h);
      h = maxDim;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);

  const blob = await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
  );
  const base64 = await blobToBase64(blob);
  return { blob, base64, mimeType: 'image/jpeg', width: w, height: h };
}

// Frame an AI-generated catalog photo cleanly to 4:5 lookbook ratio (800x1000)
export async function frameCatalogPhoto(blob, isTransparentCutout = false) {
  const img = await loadImageFromBlob(blob);
  const W = 800;
  const H = 1000;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Warm studio alabaster gradient backdrop
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, STUDIO_BG_TOP);
  grad.addColorStop(1, STUDIO_BG_BOT);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle soft studio spotlight behind garment
  const rad = ctx.createRadialGradient(W * 0.5, H * 0.45, 40, W * 0.5, H * 0.45, W * 0.65);
  rad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
  rad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, W, H);

  if (isTransparentCutout) {
    // Trim transparent margins tightly so the garment fills the card gracefully
    const tmp = document.createElement('canvas');
    tmp.width = img.naturalWidth || img.width;
    tmp.height = img.naturalHeight || img.height;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(img, 0, 0);
    const data = tctx.getImageData(0, 0, tmp.width, tmp.height).data;

    let minX = tmp.width;
    let minY = tmp.height;
    let maxX = 0;
    let maxY = 0;
    for (let y = 0; y < tmp.height; y++) {
      for (let x = 0; x < tmp.width; x++) {
        const alpha = data[(y * tmp.width + x) * 4 + 3];
        if (alpha > 20) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX <= minX || maxY <= minY) {
      minX = 0;
      minY = 0;
      maxX = tmp.width;
      maxY = tmp.height;
    }

    const cropW = maxX - minX + 1;
    const cropH = maxY - minY + 1;
    const padX = W * 0.1;
    const padY = H * 0.1;
    const maxW = W - padX * 2;
    const maxH = H - padY * 2;
    const scale = Math.min(maxW / cropW, maxH / cropH);
    const drawW = cropW * scale;
    const drawH = cropH * scale;
    const dx = (W - drawW) / 2;
    const dy = (H - drawH) / 2;

    ctx.save();
    ctx.filter = 'brightness(1.04) contrast(1.04) saturate(1.04)';
    ctx.shadowColor = 'rgba(72, 54, 44, 0.16)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 14;
    ctx.drawImage(tmp, minX, minY, cropW, cropH, dx, dy, drawW, drawH);
    ctx.restore();
  } else {
    // AI catalog image: contain or soft-cover neatly
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const scale = Math.max(W / iw, H / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }

  return await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/webp', 0.9)
  );
}

// Gentle studio polish without cutout (last-resort fast fallback)
export async function softPolishOriginal(blob) {
  const img = await loadImageFromBlob(blob);
  const W = 800;
  const H = 1000;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const scale = Math.max(W / iw, H / ih);
  const dw = iw * scale;
  const dh = ih * scale;

  ctx.save();
  ctx.filter = 'brightness(1.05) contrast(1.05) saturate(1.03)';
  ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
  ctx.restore();

  return await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/webp', 0.88)
  );
}

// On-device background removal fallback via @imgly/background-removal
let bgRemoveFn = null;

export async function localCutoutStudio(sourceBlob, onStatus) {
  try {
    if (onStatus) onStatus('Аккуратно вырезаю фон локально...');
    if (!bgRemoveFn) {
      const mod = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.5.5/+esm');
      bgRemoveFn = mod.removeBackground || mod.default;
    }
    const cutoutBlob = await bgRemoveFn(sourceBlob, {
      model: 'isnet_fp16',
      output: { format: 'image/png' }
    });
    if (onStatus) onStatus('Ставлю студийный свет...');
    return await frameCatalogPhoto(cutoutBlob, true);
  } catch (err) {
    console.warn('Local cutout fallback failed, using soft polish:', err);
    return await softPolishOriginal(sourceBlob);
  }
}
