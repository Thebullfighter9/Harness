import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const assetsRoot = path.join(root, "assets");
const supersample = 4;
const iconSizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const icnsTypes = new Map([
  [16, "icp4"],
  [32, "icp5"],
  [64, "icp6"],
  [128, "ic07"],
  [256, "ic08"],
  [512, "ic09"],
  [1024, "ic10"],
]);

const digitGlyphs = {
  0: ["111", "101", "101", "101", "111"],
  1: ["010", "110", "010", "010", "111"],
  2: ["111", "001", "111", "100", "111"],
  3: ["111", "001", "111", "001", "111"],
  4: ["101", "101", "111", "001", "001"],
  5: ["111", "100", "111", "001", "111"],
  6: ["111", "100", "111", "101", "111"],
  7: ["111", "001", "010", "010", "010"],
  8: ["111", "101", "111", "101", "111"],
  9: ["111", "101", "111", "001", "111"],
};

function parseArguments(argv) {
  let evidenceDirectory;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument !== "--evidence-dir" || !argv[index + 1]) {
      throw new Error(`Unsupported argument: ${argument}`);
    }
    evidenceDirectory = path.resolve(argv[index + 1]);
    index += 1;
  }
  return { evidenceDirectory };
}

function attributesOf(source) {
  const attributes = {};
  for (const match of source.matchAll(/([\w:-]+)="([^"]*)"/gu)) {
    attributes[match[1]] = match[2];
  }
  return attributes;
}

function numberAttribute(attributes, name, fallback) {
  const value = attributes[name];
  if (value === undefined) {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing SVG attribute: ${name}`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid SVG number for ${name}: ${value}`);
  return parsed;
}

function parseColor(value) {
  if (value === undefined || value === "none") return undefined;
  if (!/^#[0-9a-f]{6}$/iu.test(value)) throw new Error(`Unsupported SVG color: ${value}`);
  return [
    Number.parseInt(value.slice(1, 3), 16),
    Number.parseInt(value.slice(3, 5), 16),
    Number.parseInt(value.slice(5, 7), 16),
    255,
  ];
}

function parseSvg(svgPath) {
  const source = readFileSync(svgPath, "utf8");
  const svgMatch = /<svg\b([^>]*)>/u.exec(source);
  if (!svgMatch) throw new Error(`Missing SVG root: ${svgPath}`);
  const svgAttributes = attributesOf(svgMatch[1]);
  const viewBox = svgAttributes.viewBox?.trim().split(/\s+/u).map(Number);
  if (viewBox?.length !== 4 || viewBox.some((value) => !Number.isFinite(value))) {
    throw new Error(`Unsupported SVG viewBox: ${svgPath}`);
  }
  if (viewBox[0] !== 0 || viewBox[1] !== 0 || viewBox[2] !== viewBox[3]) {
    throw new Error(`SVG viewBox must be square and start at zero: ${svgPath}`);
  }

  const shapes = [];
  for (const match of source.matchAll(/<(rect|polygon|line|circle)\b([^>]*)\/>/gu)) {
    const [, kind, attributeSource] = match;
    const attributes = attributesOf(attributeSource);
    const common = {
      fill: parseColor(attributes.fill),
      stroke: parseColor(attributes.stroke),
      strokeWidth: numberAttribute(attributes, "stroke-width", 0),
    };
    if (kind === "rect") {
      shapes.push({
        kind,
        ...common,
        x: numberAttribute(attributes, "x"),
        y: numberAttribute(attributes, "y"),
        width: numberAttribute(attributes, "width"),
        height: numberAttribute(attributes, "height"),
        radius: numberAttribute(attributes, "rx", 0),
      });
    } else if (kind === "polygon") {
      const points = attributes.points
        ?.trim()
        .split(/\s+/u)
        .map((pair) => pair.split(",").map(Number));
      if (
        !points ||
        points.length < 3 ||
        points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))
      ) {
        throw new Error(`Invalid SVG polygon: ${svgPath}`);
      }
      shapes.push({ kind, ...common, points });
    } else if (kind === "line") {
      shapes.push({
        kind,
        ...common,
        x1: numberAttribute(attributes, "x1"),
        y1: numberAttribute(attributes, "y1"),
        x2: numberAttribute(attributes, "x2"),
        y2: numberAttribute(attributes, "y2"),
      });
    } else {
      shapes.push({
        kind,
        ...common,
        x: numberAttribute(attributes, "cx"),
        y: numberAttribute(attributes, "cy"),
        radius: numberAttribute(attributes, "r"),
      });
    }
  }
  if (shapes.length === 0) throw new Error(`SVG has no supported primitives: ${svgPath}`);
  return { shapes, viewBoxSize: viewBox[2] };
}

function paintPixel(canvas, width, x, y, color) {
  if (x < 0 || y < 0 || x >= width || y >= width) return;
  const offset = (y * width + x) * 4;
  canvas[offset] = color[0];
  canvas[offset + 1] = color[1];
  canvas[offset + 2] = color[2];
  canvas[offset + 3] = color[3];
}

function isInsideRoundedRectangle(pixelX, pixelY, x, y, width, height, radius) {
  if (pixelX < x || pixelY < y || pixelX > x + width || pixelY > y + height) return false;
  const boundedRadius = Math.min(radius, width / 2, height / 2);
  const nearestX = Math.max(x + boundedRadius, Math.min(pixelX, x + width - boundedRadius));
  const nearestY = Math.max(y + boundedRadius, Math.min(pixelY, y + height - boundedRadius));
  const deltaX = pixelX - nearestX;
  const deltaY = pixelY - nearestY;
  return deltaX * deltaX + deltaY * deltaY <= boundedRadius * boundedRadius;
}

function drawRoundedRectangle(canvas, width, shape, scale) {
  const x = shape.x * scale;
  const y = shape.y * scale;
  const rectangleWidth = shape.width * scale;
  const rectangleHeight = shape.height * scale;
  const radius = shape.radius * scale;
  const strokeWidth = shape.strokeWidth * scale;
  const padding = strokeWidth / 2;
  const minimumX = Math.max(0, Math.floor(x - padding));
  const maximumX = Math.min(width - 1, Math.ceil(x + rectangleWidth + padding));
  const minimumY = Math.max(0, Math.floor(y - padding));
  const maximumY = Math.min(width - 1, Math.ceil(y + rectangleHeight + padding));

  for (let pixelY = minimumY; pixelY <= maximumY; pixelY += 1) {
    for (let pixelX = minimumX; pixelX <= maximumX; pixelX += 1) {
      const sampleX = pixelX + 0.5;
      const sampleY = pixelY + 0.5;
      if (
        shape.fill &&
        isInsideRoundedRectangle(sampleX, sampleY, x, y, rectangleWidth, rectangleHeight, radius)
      ) {
        paintPixel(canvas, width, pixelX, pixelY, shape.fill);
      }
      if (!shape.stroke || strokeWidth <= 0) continue;
      const insideOuter = isInsideRoundedRectangle(
        sampleX,
        sampleY,
        x - padding,
        y - padding,
        rectangleWidth + strokeWidth,
        rectangleHeight + strokeWidth,
        radius + padding,
      );
      const insideInner = isInsideRoundedRectangle(
        sampleX,
        sampleY,
        x + padding,
        y + padding,
        Math.max(0, rectangleWidth - strokeWidth),
        Math.max(0, rectangleHeight - strokeWidth),
        Math.max(0, radius - padding),
      );
      if (insideOuter && !insideInner) paintPixel(canvas, width, pixelX, pixelY, shape.stroke);
    }
  }
}

function drawLine(canvas, width, x1, y1, x2, y2, lineWidth, color) {
  if (!color || lineWidth <= 0) return;
  const radius = lineWidth / 2;
  const minimumX = Math.max(0, Math.floor(Math.min(x1, x2) - radius));
  const maximumX = Math.min(width - 1, Math.ceil(Math.max(x1, x2) + radius));
  const minimumY = Math.max(0, Math.floor(Math.min(y1, y2) - radius));
  const maximumY = Math.min(width - 1, Math.ceil(Math.max(y1, y2) + radius));
  const deltaX = x2 - x1;
  const deltaY = y2 - y1;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;

  for (let pixelY = minimumY; pixelY <= maximumY; pixelY += 1) {
    for (let pixelX = minimumX; pixelX <= maximumX; pixelX += 1) {
      const sampleX = pixelX + 0.5;
      const sampleY = pixelY + 0.5;
      const projection =
        lengthSquared === 0
          ? 0
          : Math.max(
              0,
              Math.min(1, ((sampleX - x1) * deltaX + (sampleY - y1) * deltaY) / lengthSquared),
            );
      const nearestX = x1 + projection * deltaX;
      const nearestY = y1 + projection * deltaY;
      const distanceX = sampleX - nearestX;
      const distanceY = sampleY - nearestY;
      if (distanceX * distanceX + distanceY * distanceY <= radius * radius) {
        paintPixel(canvas, width, pixelX, pixelY, color);
      }
    }
  }
}

function fillPolygon(canvas, width, points, color) {
  if (!color) return;
  const minimumY = Math.max(0, Math.floor(Math.min(...points.map((point) => point[1]))));
  const maximumY = Math.min(width - 1, Math.ceil(Math.max(...points.map((point) => point[1]))));
  for (let pixelY = minimumY; pixelY <= maximumY; pixelY += 1) {
    const sampleY = pixelY + 0.5;
    const intersections = [];
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const next = points[(index + 1) % points.length];
      if (current[1] > sampleY === next[1] > sampleY) continue;
      intersections.push(
        current[0] + ((sampleY - current[1]) * (next[0] - current[0])) / (next[1] - current[1]),
      );
    }
    intersections.sort((left, right) => left - right);
    for (let index = 0; index + 1 < intersections.length; index += 2) {
      const minimumX = Math.max(0, Math.ceil(intersections[index] - 0.5));
      const maximumX = Math.min(width - 1, Math.floor(intersections[index + 1] - 0.5));
      for (let pixelX = minimumX; pixelX <= maximumX; pixelX += 1) {
        paintPixel(canvas, width, pixelX, pixelY, color);
      }
    }
  }
}

function drawPolygon(canvas, width, shape, scale) {
  const points = shape.points.map(([x, y]) => [x * scale, y * scale]);
  fillPolygon(canvas, width, points, shape.fill);
  if (!shape.stroke || shape.strokeWidth <= 0) return;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    drawLine(
      canvas,
      width,
      current[0],
      current[1],
      next[0],
      next[1],
      shape.strokeWidth * scale,
      shape.stroke,
    );
  }
}

function drawCircle(canvas, width, shape, scale) {
  const centerX = shape.x * scale;
  const centerY = shape.y * scale;
  const radius = shape.radius * scale;
  const strokeWidth = shape.strokeWidth * scale;
  const outerRadius = radius + strokeWidth / 2;
  const innerRadius = Math.max(0, radius - strokeWidth / 2);
  const minimumX = Math.max(0, Math.floor(centerX - outerRadius));
  const maximumX = Math.min(width - 1, Math.ceil(centerX + outerRadius));
  const minimumY = Math.max(0, Math.floor(centerY - outerRadius));
  const maximumY = Math.min(width - 1, Math.ceil(centerY + outerRadius));

  for (let pixelY = minimumY; pixelY <= maximumY; pixelY += 1) {
    for (let pixelX = minimumX; pixelX <= maximumX; pixelX += 1) {
      const deltaX = pixelX + 0.5 - centerX;
      const deltaY = pixelY + 0.5 - centerY;
      const distanceSquared = deltaX * deltaX + deltaY * deltaY;
      if (shape.fill && distanceSquared <= radius * radius) {
        paintPixel(canvas, width, pixelX, pixelY, shape.fill);
      }
      if (
        shape.stroke &&
        strokeWidth > 0 &&
        distanceSquared <= outerRadius * outerRadius &&
        distanceSquared >= innerRadius * innerRadius
      ) {
        paintPixel(canvas, width, pixelX, pixelY, shape.stroke);
      }
    }
  }
}

function downsample(source, sourceSize, outputSize) {
  const result = Buffer.alloc(outputSize * outputSize * 4);
  const samplesPerPixel = supersample * supersample;
  for (let outputY = 0; outputY < outputSize; outputY += 1) {
    for (let outputX = 0; outputX < outputSize; outputX += 1) {
      let alpha = 0;
      let redPremultiplied = 0;
      let greenPremultiplied = 0;
      let bluePremultiplied = 0;
      for (let sampleY = 0; sampleY < supersample; sampleY += 1) {
        for (let sampleX = 0; sampleX < supersample; sampleX += 1) {
          const sourceX = outputX * supersample + sampleX;
          const sourceY = outputY * supersample + sampleY;
          const sourceOffset = (sourceY * sourceSize + sourceX) * 4;
          const sampleAlpha = source[sourceOffset + 3];
          alpha += sampleAlpha;
          redPremultiplied += source[sourceOffset] * sampleAlpha;
          greenPremultiplied += source[sourceOffset + 1] * sampleAlpha;
          bluePremultiplied += source[sourceOffset + 2] * sampleAlpha;
        }
      }
      const outputOffset = (outputY * outputSize + outputX) * 4;
      result[outputOffset + 3] = Math.round(alpha / samplesPerPixel);
      if (alpha > 0) {
        result[outputOffset] = Math.round(redPremultiplied / alpha);
        result[outputOffset + 1] = Math.round(greenPremultiplied / alpha);
        result[outputOffset + 2] = Math.round(bluePremultiplied / alpha);
      }
    }
  }
  return result;
}

function renderSvg(svg, outputSize) {
  const highResolutionSize = outputSize * supersample;
  const scale = highResolutionSize / svg.viewBoxSize;
  const canvas = Buffer.alloc(highResolutionSize * highResolutionSize * 4);
  for (const shape of svg.shapes) {
    if (shape.kind === "rect") {
      drawRoundedRectangle(canvas, highResolutionSize, shape, scale);
    } else if (shape.kind === "polygon") {
      drawPolygon(canvas, highResolutionSize, shape, scale);
    } else if (shape.kind === "line") {
      drawLine(
        canvas,
        highResolutionSize,
        shape.x1 * scale,
        shape.y1 * scale,
        shape.x2 * scale,
        shape.y2 * scale,
        shape.strokeWidth * scale,
        shape.stroke,
      );
    } else {
      drawCircle(canvas, highResolutionSize, shape, scale);
    }
  }
  return downsample(canvas, highResolutionSize, outputSize);
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBuffer.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 8 + data.length);
  return chunk;
}

function encodePng(rgba, width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const scanlines = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const scanlineOffset = row * (width * 4 + 1);
    scanlines[scanlineOffset] = 0;
    rgba.copy(scanlines, scanlineOffset + 1, row * width * 4, (row + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function verifyPng(png, expectedSize) {
  if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error("Generated PNG signature is invalid");
  }
  if (png.readUInt32BE(16) !== expectedSize || png.readUInt32BE(20) !== expectedSize) {
    throw new Error(`Generated PNG dimensions are not ${expectedSize}x${expectedSize}`);
  }
}

function encodeIco(pngBySize) {
  const headerSize = 6 + icoSizes.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(icoSizes.length, 4);
  let offset = headerSize;
  const images = [];
  icoSizes.forEach((size, index) => {
    const png = pngBySize.get(size);
    const entryOffset = 6 + index * 16;
    header[entryOffset] = size === 256 ? 0 : size;
    header[entryOffset + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entryOffset + 4);
    header.writeUInt16LE(32, entryOffset + 6);
    header.writeUInt32LE(png.length, entryOffset + 8);
    header.writeUInt32LE(offset, entryOffset + 12);
    images.push(png);
    offset += png.length;
  });
  return Buffer.concat([header, ...images]);
}

function verifyIco(ico) {
  const count = ico.readUInt16LE(4);
  if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1 || count !== icoSizes.length) {
    throw new Error("Generated ICO header is invalid");
  }
  icoSizes.forEach((expectedSize, index) => {
    const entryOffset = 6 + index * 16;
    const imageLength = ico.readUInt32LE(entryOffset + 8);
    const imageOffset = ico.readUInt32LE(entryOffset + 12);
    verifyPng(ico.subarray(imageOffset, imageOffset + imageLength), expectedSize);
  });
}

function encodeIcns(pngBySize) {
  const chunks = [];
  for (const [size, type] of icnsTypes) {
    const png = pngBySize.get(size);
    const chunk = Buffer.alloc(8 + png.length);
    chunk.write(type, 0, "ascii");
    chunk.writeUInt32BE(chunk.length, 4);
    png.copy(chunk, 8);
    chunks.push(chunk);
  }
  const header = Buffer.alloc(8);
  header.write("icns", 0, "ascii");
  header.writeUInt32BE(8 + chunks.reduce((total, chunk) => total + chunk.length, 0), 4);
  return Buffer.concat([header, ...chunks]);
}

function verifyIcns(icns) {
  if (icns.toString("ascii", 0, 4) !== "icns" || icns.readUInt32BE(4) !== icns.length) {
    throw new Error("Generated ICNS header is invalid");
  }
  const actualTypes = [];
  let offset = 8;
  while (offset < icns.length) {
    const type = icns.toString("ascii", offset, offset + 4);
    const length = icns.readUInt32BE(offset + 4);
    if (length < 8 || offset + length > icns.length)
      throw new Error("Generated ICNS chunk is invalid");
    actualTypes.push(type);
    offset += length;
  }
  const expectedTypes = [...icnsTypes.values()];
  if (actualTypes.join(",") !== expectedTypes.join(",")) {
    throw new Error(`Generated ICNS types are invalid: ${actualTypes.join(",")}`);
  }
}

function fillRgba(canvas, width, x, y, rectangleWidth, rectangleHeight, color) {
  for (let pixelY = y; pixelY < y + rectangleHeight; pixelY += 1) {
    for (let pixelX = x; pixelX < x + rectangleWidth; pixelX += 1) {
      paintPixel(canvas, width, pixelX, pixelY, color);
    }
  }
}

function drawDigits(canvas, width, value, x, y, scale) {
  let cursor = x;
  for (const character of String(value)) {
    const glyph = digitGlyphs[character];
    for (let row = 0; row < glyph.length; row += 1) {
      for (let column = 0; column < glyph[row].length; column += 1) {
        if (glyph[row][column] === "1") {
          fillRgba(
            canvas,
            width,
            cursor + column * scale,
            y + row * scale,
            scale,
            scale,
            [220, 251, 255, 255],
          );
        }
      }
    }
    cursor += 4 * scale;
  }
}

function blitNearest(destination, destinationSize, source, sourceSize, x, y, displaySize) {
  for (let targetY = 0; targetY < displaySize; targetY += 1) {
    for (let targetX = 0; targetX < displaySize; targetX += 1) {
      const sourceX = Math.min(sourceSize - 1, Math.floor((targetX * sourceSize) / displaySize));
      const sourceY = Math.min(sourceSize - 1, Math.floor((targetY * sourceSize) / displaySize));
      const sourceOffset = (sourceY * sourceSize + sourceX) * 4;
      const destinationOffset = ((y + targetY) * destinationSize + x + targetX) * 4;
      const alpha = source[sourceOffset + 3] / 255;
      destination[destinationOffset] = Math.round(
        source[sourceOffset] * alpha + destination[destinationOffset] * (1 - alpha),
      );
      destination[destinationOffset + 1] = Math.round(
        source[sourceOffset + 1] * alpha + destination[destinationOffset + 1] * (1 - alpha),
      );
      destination[destinationOffset + 2] = Math.round(
        source[sourceOffset + 2] * alpha + destination[destinationOffset + 2] * (1 - alpha),
      );
      destination[destinationOffset + 3] = 255;
    }
  }
}

function createContactSheet(entries, columnCount) {
  const cellSize = 200;
  const rowCount = Math.ceil(entries.length / columnCount);
  const sheetWidth = cellSize * columnCount;
  const sheetHeight = cellSize * rowCount;
  const canvas = Buffer.alloc(sheetWidth * sheetHeight * 4);
  fillRgba(canvas, sheetWidth, 0, 0, sheetWidth, sheetHeight, [8, 19, 29, 255]);
  entries.forEach(({ rgba, size }, index) => {
    const cellX = (index % columnCount) * cellSize;
    const cellY = Math.floor(index / columnCount) * cellSize;
    fillRgba(
      canvas,
      sheetWidth,
      cellX + 4,
      cellY + 4,
      cellSize - 8,
      cellSize - 8,
      [18, 42, 57, 255],
    );
    drawDigits(canvas, sheetWidth, size, cellX + 14, cellY + 14, 3);
    blitNearest(canvas, sheetWidth, rgba, size, cellX + 28, cellY + 42, 144);
  });
  return {
    height: sheetHeight,
    png: encodePng(canvas, sheetWidth, sheetHeight),
    width: sheetWidth,
  };
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex").toUpperCase();
}

function writeOutput(filePath, contents, outputs) {
  writeFileSync(filePath, contents);
  outputs.push({ filePath, hash: sha256(contents), length: contents.length });
}

const { evidenceDirectory } = parseArguments(process.argv.slice(2));
const iconSvg = parseSvg(path.join(assetsRoot, "icon.svg"));
const traySvg = parseSvg(path.join(assetsRoot, "tray.svg"));
const trayTemplateSvg = parseSvg(path.join(assetsRoot, "trayTemplate.svg"));
const iconRgbaBySize = new Map();
const iconPngBySize = new Map();
for (const size of iconSizes) {
  const rgba = renderSvg(iconSvg, size);
  const png = encodePng(rgba, size, size);
  verifyPng(png, size);
  iconRgbaBySize.set(size, rgba);
  iconPngBySize.set(size, png);
}

const trayRgba = renderSvg(traySvg, 64);
const trayPng = encodePng(trayRgba, 64, 64);
const trayTemplate22Rgba = renderSvg(trayTemplateSvg, 22);
const trayTemplate22Png = encodePng(trayTemplate22Rgba, 22, 22);
const trayTemplate44Rgba = renderSvg(trayTemplateSvg, 44);
const trayTemplate44Png = encodePng(trayTemplate44Rgba, 44, 44);
verifyPng(trayPng, 64);
verifyPng(trayTemplate22Png, 22);
verifyPng(trayTemplate44Png, 44);

const ico = encodeIco(iconPngBySize);
const icns = encodeIcns(iconPngBySize);
verifyIco(ico);
verifyIcns(icns);

const outputs = [];
writeOutput(path.join(assetsRoot, "icon.png"), iconPngBySize.get(512), outputs);
writeOutput(path.join(assetsRoot, "icon.ico"), ico, outputs);
writeOutput(path.join(assetsRoot, "icon.icns"), icns, outputs);
writeOutput(path.join(assetsRoot, "tray.png"), trayPng, outputs);
writeOutput(path.join(assetsRoot, "trayTemplate.png"), trayTemplate22Png, outputs);
writeOutput(path.join(assetsRoot, "trayTemplate@2x.png"), trayTemplate44Png, outputs);

if (evidenceDirectory) {
  mkdirSync(evidenceDirectory, { recursive: true });
  for (const size of iconSizes) {
    writeOutput(path.join(evidenceDirectory, `icon-${size}.png`), iconPngBySize.get(size), outputs);
  }
  writeOutput(path.join(evidenceDirectory, "tray-64.png"), trayPng, outputs);
  writeOutput(path.join(evidenceDirectory, "tray-template-22.png"), trayTemplate22Png, outputs);
  writeOutput(path.join(evidenceDirectory, "tray-template-44.png"), trayTemplate44Png, outputs);
  const iconSheet = createContactSheet(
    iconSizes.map((size) => ({ rgba: iconRgbaBySize.get(size), size })),
    3,
  );
  const traySheet = createContactSheet(
    [
      { rgba: trayTemplate22Rgba, size: 22 },
      { rgba: trayTemplate44Rgba, size: 44 },
      { rgba: trayRgba, size: 64 },
    ],
    3,
  );
  writeOutput(path.join(evidenceDirectory, "icon-contact-sheet.png"), iconSheet.png, outputs);
  writeOutput(path.join(evidenceDirectory, "tray-contact-sheet.png"), traySheet.png, outputs);
}

for (const output of outputs) {
  console.log(`${output.hash}  ${output.length}  ${output.filePath}`);
}
