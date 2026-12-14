export const foodPhoto = { label: "食物", maxSide: 1024, quality: 82 };
export const ticketPhoto = { label: "票根", maxSide: 1600, quality: 88 };
export const photoLimit = 2 * 1024 * 1024;

export async function preparePhoto(file, { label, maxSide, quality }) {
  if (!file.type.startsWith("image/") || file.size > 25 * 1024 * 1024) throw new Error(`请选择25MB以内的${label}照片`);
  const source = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("照片无法读取，请换一张 JPG 或 PNG 照片"));
      img.src = source;
    });
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality / 100));
    if (!blob || blob.size > photoLimit) throw new Error("照片处理失败，请换一张照片");
    return { blob, url: URL.createObjectURL(blob) };
  } finally {
    URL.revokeObjectURL(source);
  }
}
