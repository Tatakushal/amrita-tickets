const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');

const UPLOAD_ROOT = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : process.env.VERCEL
  ? '/tmp/uploads'
  : path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(UPLOAD_ROOT)) {
  fs.mkdirSync(UPLOAD_ROOT, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_ROOT);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.png';
    const safeExt = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ? ext : '.png';
    cb(null, `${Date.now()}-${uuidv4().slice(0, 8)}${safeExt}`);
  },
});

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 5 }, // 5MB max, up to 5 files
  fileFilter: (_req, file, cb) => {
    // Strictly allow safe raster images only (blocks image/svg+xml XSS payloads)
    if (file.mimetype && ALLOWED_IMAGE_MIMES.has(file.mimetype.toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error('Only safe raster images (PNG, JPG, WebP, GIF) are allowed. SVG files are blocked for security.'));
    }
  },
});

/**
 * On Vercel, mirrors multer-uploaded files from /tmp/uploads into private Vercel Blob
 * so uploaded event review photos, banners, and hall layouts persist across containers.
 */
async function persistUploadedFile(file) {
  if (!file) return '';
  if (process.env.VERCEL && (process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID)) {
    try {
      const { put } = await import('@vercel/blob');
      const buf = fs.readFileSync(file.path);
      await put(`uploads/${file.filename}`, buf, {
        access: 'private',
        allowOverwrite: true,
        addRandomSuffix: false,
        contentType: file.mimetype || 'image/png',
      });
    } catch (err) {
      console.error('[Blob Upload] Failed to persist image:', err.message);
    }
  }
  return `/uploads/${file.filename}`;
}

module.exports = { upload, UPLOAD_ROOT, persistUploadedFile };
