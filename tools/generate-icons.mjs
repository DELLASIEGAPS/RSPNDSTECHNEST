import { mkdir, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";

const outputDirectory = new URL("../manifest/assets/", import.meta.url);
const frontendAssetDirectory = new URL("../apps/web-addin/public/assets/", import.meta.url);
await mkdir(outputDirectory, { recursive: true });
await mkdir(frontendAssetDirectory, { recursive: true });

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function makeIcon(size) {
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    rows[rowStart] = 0;
    for (let x = 0; x < size; x += 1) {
      const offset = rowStart + 1 + x * 4;
      const edge = Math.min(x, y, size - x - 1, size - y - 1);
      const inside = edge >= Math.max(1, Math.floor(size * 0.06));
      const center = x > size * 0.27 && x < size * 0.75 && y > size * 0.2 && y < size * 0.8;
      rows[offset] = inside && center ? 255 : 7;
      rows[offset + 1] = inside && center ? 255 : 90;
      rows[offset + 2] = inside && center ? 255 : 156;
      rows[offset + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 64, 80]) {
  const icon = makeIcon(size);
  await writeFile(new URL(`icon-${size}.png`, outputDirectory), icon);
  await writeFile(new URL(`icon-${size}.png`, frontendAssetDirectory), icon);
}
