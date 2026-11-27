// Shrinks photos before upload so they load fast and the free storage lasts.

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unsupported')); };
    img.src = url;
  });
}

function drawScaled(img, maxSide, quality) {
  const w0 = img.naturalWidth, h0 = img.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => {
      // Free the canvas memory straight away (important on iPhone).
      canvas.width = canvas.height = 0;
      b ? resolve({ blob: b, width: w, height: h }) : reject(new Error('encode'));
    }, 'image/jpeg', quality);
  });
}

// Returns { full, thumb, width, height } as JPEG blobs.
export async function preparePhoto(file) {
  const { img, url } = await loadImage(file);
  try {
    const full = await drawScaled(img, 1600, 0.82);
    const thumb = await drawScaled(img, 480, 0.75);
    return { full: full.blob, thumb: thumb.blob, width: full.width, height: full.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
