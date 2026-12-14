import sharp from "sharp";
import { photoLimit } from "./photo";
import { readLimitedBody } from "./voice-server";

const photoModel = "@cf/meta/llama-4-scout-17b-16e-instruct";

export async function readPhoto(request, { label, maxSide, quality }) {
  const type = request.headers.get("content-type") || "";
  if (!type.startsWith("multipart/form-data")) throw new Error(`请选择${label}照片`);
  const body = await readLimitedBody(request, photoLimit + 64 * 1024, "照片过大，请重新选择或压缩后重试");
  const form = await new Response(body, { headers: { "content-type": type } }).formData();
  const photo = form.get("photo");
  if (!photo?.size || typeof photo.arrayBuffer !== "function") throw new Error(`请选择${label}照片`);
  if (photo.size > photoLimit) throw new Error("照片过大，请重新选择或压缩后重试");
  if (!["image/jpeg", "image/png", "image/webp"].includes(photo.type)) throw new Error("请使用 JPG、PNG 或 WebP 照片");
  try {
    const image = sharp(Buffer.from(await photo.arrayBuffer()), { limitInputPixels: 20000000 });
    const metadata = await image.metadata();
    if (!["jpeg", "png", "webp"].includes(metadata.format) || (metadata.pages || 1) > 1) throw new Error();
    // Decode and re-encode to strip EXIF and location before sending to the model.
    return await image.rotate().resize(maxSide, maxSide, { fit: "inside", withoutEnlargement: true }).jpeg({ quality }).toBuffer();
  } catch {
    throw new Error(`照片无法读取，请换一张清晰的${label}照片`);
  }
}

export async function recognizePhoto(image, config, { label }, prompt, fetcher = fetch) {
  const response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}/ai/run/${photoModel}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${image.toString("base64")}` } },
      ] }],
      max_tokens: 1200, temperature: 0.1, response_format: { type: "json_object" },
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (response.status === 429) throw new Error(`${label}识别额度或请求频率达到上限，请稍后重试`);
  if ([401, 403].includes(response.status)) throw new Error(`${label}识别服务权限不足，请检查服务端配置`);
  const data = response.ok && await response.json();
  if (!data || data.success === false) throw new Error(`${label}识别服务暂时不可用，请稍后重试`);
  return data.result?.response;
}
