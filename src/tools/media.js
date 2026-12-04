import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveSafePath } from './fs.js';

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

function detectMimeAndDims(buf, ext) {
  // PNG
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return { mimeType: 'image/png', format: 'PNG', width, height };
  }
  // GIF87a / GIF89a
  if (buf.length >= 10 && buf.slice(0, 4).toString('ascii') === 'GIF8') {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    const version = buf.slice(0, 6).toString('ascii');
    let frames = 0;
    for (let i = 10; i < buf.length - 1; i++) {
      if (buf[i] === 0x21 && buf[i + 1] === 0xf9) frames++;
    }
    if (frames === 0) frames = 1;
    return { mimeType: 'image/gif', format: version, width, height, frames, animated: frames > 1 };
  }
  // JPEG
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    let width = null;
    let height = null;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xc3 && i + 8 < buf.length) {
        height = buf.readUInt16BE(i + 5);
        width = buf.readUInt16BE(i + 7);
        break;
      }
      i += 2 + Math.max(2, len);
    }
    return { mimeType: 'image/jpeg', format: 'JPEG', width, height };
  }
  // WEBP
  if (buf.length >= 30 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp', format: 'WEBP', width: null, height: null };
  }

  const mimeMap = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
  };
  return { mimeType: mimeMap[ext] || 'application/octet-stream', format: ext.slice(1).toUpperCase() || 'IMAGE' };
}

export async function toolReadImage(args, cwd) {
  const filePath = resolveSafePath(cwd, args.path);
  const stat = await fs.stat(filePath);
  if (stat.size > MAX_IMAGE_BYTES) {
    throw new Error(`Image too large (${stat.size} bytes, limit ${MAX_IMAGE_BYTES} bytes).`);
  }
  const buf = await fs.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const info = detectMimeAndDims(buf, ext);
  const dims = info.width && info.height ? `${info.width}x${info.height}` : 'unknown dimensions';
  const summary = `Image ${filePath} (${info.format}, ${dims}, ${stat.size} bytes, ${info.mimeType})`;

  if (info.mimeType === 'image/svg+xml') {
    return { output: `${summary}\n${buf.toString('utf8').slice(0, 16_000)}` };
  }

  return {
    output: summary,
    attachments: [
      {
        name: path.basename(filePath),
        mimeType: info.mimeType,
        data: buf.toString('base64'),
      },
    ],
  };
}

export async function toolReadGif(args, cwd) {
  const filePath = resolveSafePath(cwd, args.path);
  const stat = await fs.stat(filePath);
  if (stat.size > MAX_IMAGE_BYTES) {
    throw new Error(`GIF too large (${stat.size} bytes, limit ${MAX_IMAGE_BYTES} bytes).`);
  }
  const buf = await fs.readFile(filePath);
  const info = detectMimeAndDims(buf, '.gif');
  if (info.mimeType !== 'image/gif') {
    throw new Error(`File is not a valid GIF: ${filePath}`);
  }
  const dims = info.width && info.height ? `${info.width}x${info.height}` : 'unknown dimensions';
  const anim = info.animated ? `animated, ${info.frames} frames` : 'static, 1 frame';
  return {
    output: `GIF ${filePath} (${info.format}, ${dims}, ${anim}, ${stat.size} bytes)`,
    attachments: [
      {
        name: path.basename(filePath),
        mimeType: 'image/gif',
        data: buf.toString('base64'),
      },
    ],
  };
}
