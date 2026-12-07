import sharp from "sharp";
import type { CaptureTuning, ImageOutcome } from "../types.js";
import { MIME_BY_FORMAT } from "../types.js";
import { AppError } from "./errors.js";

const MAX_INPUT_PIXELS = 268_402_689; // ~16k x 16k guard rail
const MAX_ATTEMPTS = 10;

type SharpMetadata = Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;

/**
 * Downscale to `maxDimension`, convert to the requested format, then iteratively
 * reduce quality/scale until the buffer fits `maxBytes`. Never fails silently.
 */
export async function finalizeImage(input: Buffer, tuning: CaptureTuning): Promise<ImageOutcome> {
  let metadata: SharpMetadata;
  try {
    metadata = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "none" }).metadata();
  } catch (error) {
    throw new AppError("internal", "Captured image could not be decoded.", {
      cause: error,
      hint: "Report this with the page URL.",
    });
  }
  if (!metadata.width || !metadata.height) {
    throw new AppError("internal", "Captured image has no dimensions.");
  }

  let scale = Math.min(1, tuning.maxDimension / Math.max(metadata.width, metadata.height));
  let quality = tuning.quality;
  let result: ImageOutcome | undefined;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const width = Math.max(1, Math.round(metadata.width * scale));
    const height = Math.max(1, Math.round(metadata.height * scale));

    let pipeline = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "none" });
    if (width !== metadata.width || height !== metadata.height) {
      pipeline = pipeline.resize(width, height, { fit: "inside", withoutEnlargement: true });
    }

    if (tuning.format === "jpeg") {
      pipeline = pipeline.flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:2:0" });
    } else if (tuning.format === "webp") {
      pipeline = pipeline.webp({ quality, effort: 4 });
    } else {
      pipeline = pipeline.png({ compressionLevel: 9, palette: true, quality, effort: 7 });
    }

    const data = await pipeline.toBuffer();
    const outMeta = await sharp(data).metadata();
    result = {
      data,
      mimeType: MIME_BY_FORMAT[tuning.format],
      format: tuning.format,
      width: outMeta.width ?? width,
      height: outMeta.height ?? height,
      bytes: data.byteLength,
    };

    if (data.byteLength <= tuning.maxBytes) return result;

    // Shrink quality first, then dimensions.
    if (quality > 35) {
      quality = Math.max(30, quality - 15);
    } else {
      scale *= 0.8;
      quality = tuning.quality;
    }
  }

  throw new AppError(
    "output_too_large",
    `Screenshot is ${result?.bytes ?? 0} bytes after compression; cap is ${tuning.maxBytes}.`,
    {
      hint: "Use format=jpeg with lower quality, a smaller viewport, or saveToDisk=true.",
    },
  );
}

export async function imageDimensions(buffer: Buffer): Promise<{ width: number; height: number }> {
  const meta = await sharp(buffer).metadata();
  return { width: meta.width ?? 0, height: meta.height ?? 0 };
}
