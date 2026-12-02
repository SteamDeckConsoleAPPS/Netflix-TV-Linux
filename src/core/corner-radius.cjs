'use strict';

const MAX_GEOMETRY = 16384;
const bounded = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_GEOMETRY ? value : 0;

function radiusValue(value, seen = new Set()) {
  if (typeof value === 'number') return bounded(value);
  if (!value || typeof value !== 'object' || seen.has(value) || seen.size >= 4) return 0;
  seen.add(value);
  if (Object.hasOwn(value, 'cornerRadius')) return radiusValue(value.cornerRadius, seen);
  // The current viewer has one radius, preserving the existing max-corner mapping.
  return Math.max(...[['topLeft', 'tl'], ['topRight', 'tr'], ['bottomLeft', 'bl'], ['bottomRight', 'br']].map(([key, native]) => bounded(value[key] === undefined ? value[native] : value[key])));
}

function normalizeCornerRadius(value, width, height, scale = 1) {
  const wrapped = Boolean(value && typeof value === 'object' && Object.hasOwn(value, 'cornerRadius'));
  const radius = radiusValue(value);
  const factor = typeof scale === 'number' && Number.isFinite(scale) && scale > 0 && scale <= 16 ? scale : 1;
  const limit = [width, height].every(number => typeof number === 'number' && Number.isFinite(number) && number > 0) ? Math.min(width, height) / 2 : MAX_GEOMETRY;
  const rawOffset = wrapped ? value.cropOffset : undefined;
  const validOffset = rawOffset === undefined || rawOffset === null || (typeof rawOffset === 'object' && ['x', 'y'].every(key => rawOffset[key] === undefined || typeof rawOffset[key] === 'number' && Number.isFinite(rawOffset[key]) && Math.abs(rawOffset[key]) <= MAX_GEOMETRY));
  const cropOffset = validOffset && rawOffset ? { x: rawOffset.x || 0, y: rawOffset.y || 0 } : null;
  return {
    wrapped, radius, scaledRadius: Math.min(radius * factor, limit),
    clipToSize: wrapped && value.cropToSize === true,
    cropOffset,
    unsupportedCropOffset: !validOffset,
  };
}

function cornerImageCrop(shape, image, { width, height, sourceWidth, sourceHeight, imageScale = 1 } = {}) {
  if (!shape || !image || typeof image !== 'object' || !(shape.clipToSize || image.cropToSize === true) || shape.unsupportedCropOffset || image.sourceRect) return null;
  if (![width, height, sourceWidth, sourceHeight, imageScale].every(value => typeof value === 'number' && Number.isFinite(value) && value > 0) || imageScale > 16 || Math.max(width, height, sourceWidth, sourceHeight) > MAX_GEOMETRY) return null;
  // Original helper 316853 uses layout-space origins, not image-pixel origins.
  // The explicit wrapper offset overrides image origins only with cropToSize.
  const offset = shape.clipToSize && shape.cropOffset || { x: image.sourceOffsetX ?? 0, y: image.sourceOffsetY ?? 0 };
  if (![offset.x, offset.y].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_GEOMETRY)) return null;
  const scaledWidth = sourceWidth * imageScale, scaledHeight = sourceHeight * imageScale;
  if (offset.x + width > scaledWidth + 1e-6 || offset.y + height > scaledHeight + 1e-6) return null;
  return { x: offset.x / scaledWidth, y: offset.y / scaledHeight, width: Math.min(1, width / scaledWidth), height: Math.min(1, height / scaledHeight) };
}

module.exports = { normalizeCornerRadius, cornerImageCrop };
