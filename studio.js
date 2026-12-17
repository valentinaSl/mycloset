// Fast, clean client-side photo compression (no buggy browser auto-cutout — full studio retouch is done via Agent Nano Banana)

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

// Resize & compress raw camera photo cleanly for instant upload and Agent Nano Banana queue
export async function compressPhoto(file, maxDim = 960, quality = 0.85) {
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

// Clean 4:5 lookbook preview crop (no destructive cutout — keeps full garment intact until Agent polishes it)
export async function softPolishOriginal(blob) {
  const img = await loadImageFromBlob(blob);
  const W = 800;
  const H = 1000;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#F7F3EE';
  ctx.fillRect(0, 0, W, H);

  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const scale = Math.min(W / iw, H / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);

  return await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/webp', 0.88)
  );
}
