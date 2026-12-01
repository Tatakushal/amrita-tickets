const crypto = require('crypto');
const QRCode = require('qrcode');

/**
 * Generates a cryptographically strong, URL-safe QR token for a ticket.
 * Prefixing with AMR- makes visual debugging easy while keeping 128 bits of entropy.
 */
function generateQrToken() {
  return `AMR-${crypto.randomBytes(16).toString('hex').toUpperCase()}`;
}

/**
 * Generates a Data URL (base64 PNG) for rendering in web UIs.
 */
async function generateQrDataUrl(qrToken) {
  return QRCode.toDataURL(qrToken, {
    width: 320,
    margin: 2,
    color: { dark: '#0b0f19', light: '#ffffff' },
    errorCorrectionLevel: 'M',
  });
}

/**
 * Generates a PNG Buffer suitable for inline CID attachment in Nodemailer emails.
 */
async function generateQrBuffer(qrToken) {
  return QRCode.toBuffer(qrToken, {
    width: 320,
    margin: 2,
    color: { dark: '#0b0f19', light: '#ffffff' },
    errorCorrectionLevel: 'M',
  });
}

module.exports = {
  generateQrToken,
  generateQrDataUrl,
  generateQrBuffer,
};
