import { execFile } from 'node:child_process';
import { Router } from 'express';
import { imageSize } from 'image-size';
import multer from 'multer';
import { z } from 'zod';

const maxFileBytes = 5 * 1024 * 1024;
const maxInputDimension = 4096;
const maxOutputDimension = 2048;
const dimension = z.string().min(1).refine((value) => !/\D/.test(value))
  .transform(Number).pipe(z.int().min(1).max(maxOutputDimension));
const resizeFields = z.strictObject({
  width: dimension,
  height: dimension,
  preserveAspectRatio: z.enum(['true', 'false']).default('true'),
});

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpegSignature = Buffer.from([255, 216, 255]);
const upload = multer({
  limits: { fileSize: maxFileBytes, files: 1, fields: 3, parts: 4, fieldSize: 32 },
}).single('image');

export const imageResize = Router();

imageResize.post('/images/resize', (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    return res.status(415).json({ error: 'Use multipart/form-data' });
  }

  upload(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Image must be at most 5 MiB' });
    }
    return res.status(400).json({ error: 'Invalid multipart upload' });
  });
}, async (req, res) => {
  const fields = resizeFields.safeParse(req.body);
  if (!fields.success || !req.file?.buffer.length) {
    return res.status(400).json({
      error: 'Provide one image, integer width and height from 1 to 2048, and optionally preserveAspectRatio of true or false',
    });
  }

  const input = req.file.buffer;
  const format = input.subarray(0, pngSignature.length).equals(pngSignature) ? 'png'
    : input.subarray(0, jpegSignature.length).equals(jpegSignature) ? 'jpeg' : undefined;
  if (!format) return res.status(415).json({ error: 'Use a PNG or JPEG image' });

  let source;
  try {
    source = imageSize(input);
  } catch {
    return res.status(422).json({ error: 'Could not read image' });
  }
  if (source.width < 1 || source.height < 1) {
    return res.status(422).json({ error: 'Invalid image dimensions' });
  }
  if (source.width > maxInputDimension || source.height > maxInputDimension) {
    return res.status(413).json({ error: 'Input width and height must be at most 4096 pixels' });
  }

  let { width, height } = fields.data;
  if (fields.data.preserveAspectRatio === 'true') {
    const scale = Math.min(width / source.width, height / source.height);
    width = Math.max(1, Math.round(source.width * scale));
    height = Math.max(1, Math.round(source.height * scale));
  }

  try {
    const output = await resize(input, format, width, height);
    return res.type(`image/${format}`).set('Cache-Control', 'no-store').send(output);
  } catch (error) {
    if (error instanceof InvalidImageError) {
      return res.status(422).json({ error: 'Could not decode image' });
    }
    return res.status(500).json({ error: 'Could not resize image' });
  }
});

class InvalidImageError extends Error {}

async function resize(input: Buffer, format: 'png' | 'jpeg', width: number, height: number) {
  const { default: ffmpeg } = await import('@ffmpeg-installer/ffmpeg');
  const codec = format === 'png' ? 'png' : 'mjpeg';
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(ffmpeg.path, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-filter_threads', '1',
      '-protocol_whitelist', 'pipe', '-f', `${format}_pipe`, '-threads', '1',
      '-max_pixels', String(maxInputDimension ** 2), '-noautorotate', '-i', 'pipe:0',
      '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${width}:${height},setsar=1`,
      '-map_metadata', '-1', '-c:v', codec, '-threads', '1', '-f', 'image2pipe', 'pipe:1',
    ], { encoding: 'buffer', timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 36 * 1024 * 1024 },
    (error, output) => {
      if (error && typeof error.code !== 'number') return reject(error);
      if (error || output.length === 0) return reject(new InvalidImageError());
      resolve(output);
    });
    // FFmpeg can reject malformed input and close the pipe before the write finishes.
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') reject(error);
    });
    child.stdin?.end(input);
  });
}
