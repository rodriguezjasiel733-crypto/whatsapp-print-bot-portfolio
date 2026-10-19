bot_v6_code = """// ============================================================================
// BOT2 - ASISTENTE HUMANO DE IMPRESIONES + EDITOR DE IMÁGENES Y COLLAGES
// Versión blindada contra bloqueos, reinicios y fallos de envío de vista previa
// ============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec, execFile } = require('child_process');

// --- PROTECCIÓN GLOBAL CONTRA CAÍDAS O REINICIOS INESPERADOS ---
process.on('uncaughtException', (err) => {
  console.error('⚠️ [ blindaje ] Excepción capturada (el bot sigue activo):', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [ blindaje ] Promesa rechazada capturada (el bot sigue activo):', reason);
});

// --- PARCHE AUTOMÁTICO PARA WHATSAPP-WEB.JS ---
function aplicarParcheWWebJS() {
  try {
    const msgPath = path.join(__dirname, 'node_modules/whatsapp-web.js/src/structures/Message.js');
    if (fs.existsSync(msgPath)) {
      let content = fs.readFileSync(msgPath, 'utf8');
      if (!content.includes('data.id.$1')) {
        content = content.replace(
          'this.id = data.id;',
          'this.id = (data.id && !data.id._serialized && data.id.$1) ? Object.assign({}, data.id, { _serialized: data.id.$1 }) : data.id;'
        );
        fs.writeFileSync(msgPath, content, 'utf8');
      }
    }
    const utilsPath = path.join(__dirname, 'node_modules/whatsapp-web.js/src/util/Injected/Utils.js');
    if (fs.existsSync(utilsPath)) {
      let uContent = fs.readFileSync(utilsPath, 'utf8');
      if (!uContent.includes('msg.id.$1')) {
        uContent = uContent.replace(
          'const msg = message.serialize();',
          'const msg = message ? message.serialize() : {}; if (msg && msg.id && !msg.id._serialized && msg.id.$1) { msg.id._serialized = msg.id.$1; }'
        );
        fs.writeFileSync(utilsPath, uContent, 'utf8');
      }
    }
  } catch (e) {}
}
aplicarParcheWWebJS();

const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const pdf = require('pdf-page-counter');

// ================= CONFIGURACIÓN DEL NEGOCIO (BOT2) =================
const NOMBRE_BOT = 'Bot2';
const NOMBRE_NEGOCIO = 'Jr Software / Papelería y Ciber';
const HORARIO = 'Lunes a Domingo de 8:00 AM a 9:00 PM';

const IMPRESORA_BN_DEFAULT = 'M337x-387x-407x-Series'; // Samsung Láser (B/N)
const IMPRESORA_COLOR_DEFAULT = 'Epson_Color';          // Futura Epson EcoTank (Color)

const PRECIO_BN = 2.00;         // Hoja en Blanco y Negro
const PRECIO_COLOR_MIN = 3.00;  // Poquito color (<=12% cobertura)
const PRECIO_COLOR_MED = 5.00;  // Media hoja de color (24%-48% cobertura)
const PRECIO_COLOR_ALTO = 8.00; // Hoja completa con margen normal (65%-88% cobertura)
const PRECIO_COLOR_MAX = 10.00; // Hoja 100% saturada sin márgenes (>88% cobertura)
// ====================================================================

const RUTA_ARCHIVOS = path.join(__dirname, 'archivos');
const DB_FILE = path.join(__dirname, 'ordenes.json');
const CONFIG_FILE = path.join(__dirname, 'config.json');
const PY_RENDER_SCRIPT = path.join(__dirname, 'render_collage.py');

if (!fs.existsSync(RUTA_ARCHIVOS)) fs.mkdirSync(RUTA_ARCHIVOS, { recursive: true });

// Crear script auxiliar en Python (PIL) para renderizar collages en 0.2s sin trabar Chromium
const codigoPythonRender = `import sys, json
from PIL import Image, ImageEnhance, ImageOps

def main():
     data = json.loads(sys.stdin.read())
     img_paths = data["imagenes"]
     cfg = data["edicion"]
     out_jpg = data["out_jpg"]
     out_pdf = data["out_pdf"]

     orient = cfg.get("orientacion", "vertical")
     W, H = (1650, 1275) if orient == "horizontal" else (1275, 1650)
     canvas_img = Image.new("RGB", (W, H), (255, 255, 255))
     margin = 65
     avail_w = W - 2 * margin
     avail_h = H - 2 * margin

     layout = cfg.get("layout", "auto")
     imgs_loaded = [Image.open(p).convert("RGB") for p in img_paths]
     if layout == "repetir_4" and len(imgs_loaded) == 1:
         imgs_loaded = imgs_loaded * 4
     elif layout == "repetir_2" and len(imgs_loaded) == 1:
         imgs_loaded = imgs_loaded * 2

     n = len(imgs_loaded)
     if layout == "auto":
         if n == 1: layout = "unica"
         elif n == 2: layout = "2_vertical"
         elif n <= 4: layout = "collage_2x2"
         else: layout = "mosaico"

     boxes = []
     if layout == "esquinas":
         bw, bh = int(avail_w * 0.41), int(avail_h * 0.41)
         boxes = [
             (margin, margin, bw, bh),
             (W - margin - bw, margin, bw, bh),
             (margin, H - margin - bh, bw, bh),
             (W - margin - bw, H - margin - bh, bw, bh)
         ]
         while len(imgs_loaded) < 4:
             imgs_loaded.append(imgs_loaded[len(imgs_loaded) - 1])
     elif layout in ("collage_2x2", "repetir_4"):
         gap = 32
         bw, bh = (avail_w - gap) // 2, (avail_h - gap) // 2
         boxes = [
             (margin, margin, bw, bh),
             (margin + bw + gap, margin, bw, bh),
             (margin, margin + bh + gap, bw, bh),
             (margin + bw + gap, margin + bh + gap, bw, bh)
         ]
     elif layout in ("2_vertical", "repetir_2"):
         gap = 32
         bw, bh = avail_w, (avail_h - gap) // 2
         boxes = [(margin, margin, bw, bh), (margin, margin + bh + gap, bw, bh)]
     elif layout == "2_horizontal":
         gap = 32
         bw, bh = (avail_w - gap) // 2, avail_h
         boxes = [(margin, margin, bw, bh), (margin + bw + gap, margin, bw, bh)]
     elif layout == "mosaico":
         cols = 2 if n <= 6 else 3
         rows = (n + cols - 1) // cols
         gap = 22
         bw = (avail_w - gap * (cols - 1)) // cols
         bh = (avail_h - gap * (rows - 1)) // rows
         for idx in range(n):
             r, c = divmod(idx, cols)
             boxes.append((margin + c * (bw + gap), margin + r * (bh + gap), bw, bh))
     else:
         boxes = [(margin, margin, avail_w, avail_h)]

     escala = max(15.0, min(100.0, float(cfg.get("tamanoPct", 92)))) / 100.0
     rot = int(cfg.get("rotacion", 0))
     brillo = float(cfg.get("brillo", 100)) / 100.0
     contraste = float(cfg.get("contraste", 100)) / 100.0
     gris = bool(cfg.get("gris", False))

     for im, (bx, by, bw, bh) in zip(imgs_loaded, boxes):
         work = im.copy()
         if rot:
             work = work.rotate(-rot, expand=True)
         if gris:
             work = ImageOps.grayscale(work).convert("RGB")
         if abs(brillo - 1.0) > 0.02:
             work = ImageEnhance.Brightness(work).enhance(brillo)
         if abs(contraste - 1.0) > 0.02:
             work = ImageEnhance.Contrast(work).enhance(contraste)

         tw = max(20, int(bw * escala))
         th = max(20, int(bh * escala))
         resample_mode = getattr(Image, "Resampling", Image).LANCZOS
         work.thumbnail((tw, th), resample_mode)
         px = bx + (bw - work.width) // 2
         py = by + (bh - work.height) // 2
         canvas_img.paste(work, (px, py))

     canvas_img.save(out_jpg, "JPEG", quality=86)
     canvas_img.save(out_pdf, "PDF", resolution=150.0)
     print("OK")

if __name__ == "__main__":
    main()
`;
try { fs.writeFileSync(PY_RENDER_SCRIPT, codigoPythonRender, 'utf8'); } catch (e) {}

let ordenes = {};
if (fs.existsSync(DB_FILE)) {
  try { ordenes = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { ordenes = {}; }
}
function guardarOrdenes() {
  fs.writeFileSync(DB_FILE, JSON.stringify(ordenes, null, 2), 'utf8');
}

let config = {
  grupoCaja: null,
  geminiApiKey: process.env.GEMINI_API_KEY || 'YOUR_GEMINI_API_KEY',
  impresoraBN: IMPRESORA_BN_DEFAULT,
  impresoraColor: IMPRESORA_COLOR_DEFAULT,
  colorDisponible: true
};
if (fs.existsSync(CONFIG_FILE)) {
  try {
    const cargado = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    config = Object.assign(config, cargado);
  } catch (e) {}
}
function guardarConfig() {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
}

const sesiones = {};
const preferenciasDiseno = {}; // Guarda si el cliente pidió "esquinas" o "collage" antes de mandar las fotos
const historialChat = {};
const colaAlbum = {};
const idsProcesados = new Set();
const mensajesPropios = new Set();
const INICIO_BOT = Math.floor(Date.now() / 1000);

const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: {
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  }
});

console.log(`⏳ Iniciando ${NOMBRE_BOT}: Abriendo Chromium y cargando sesión...`);
client.on('loading_screen', (p, m) => console.log('🔄 Cargando WhatsApp:', p + '% -', m));
client.on('authenticated', () => console.log('🔐 Sesión autenticada correctamente.'));
client.on('auth_failure', m => console.log('❌ Fallo de sesión:', m));

client.on('qr', (qr) => {
  console.log('\\n📱 Escanea este código QR con tu WhatsApp:\\n');
  qrcode.generate(qr, { small: true });
});

client.on('ready', async () => {
  console.log('====================================================');
  console.log(`✅ ${NOMBRE_BOT} CONECTADO Y LISTO (MODO HUMANO + EDITOR DE FOTOS)`);
  console.log('🖨️  Impresora B/N:', config.impresoraBN);
  console.log('🎨 Impresora Color:', config.impresoraColor);
  const testRes = await probarConexionGemini();
  console.log('🧠 Estado Gemini API:', testRes.ok ? `Conectado (${testRes.modelo})` : `Usando Motor Humano Local (${testRes.error})`);
  console.log('====================================================');
});

// Envío de texto seguro (con sendSeen: false para no trabar chats @lid)
async function enviar(chatId, texto) {
  try {
    const firmado = '\\u200B' + texto;
    mensajesPropios.add(firmado.trim());
    setTimeout(() => mensajesPropios.delete(firmado.trim()), 20000);
    const res = await client.sendMessage(chatId, firmado, { sendSeen: false });
    if (res && res.id && res.id.id) idsProcesados.add(res.id.id);
    return res;
  } catch (err) {
    console.error('Error al enviar mensaje de texto:', err.message);
    return null;
  }
}

// Envío de imagen de vista previa blindado con 3 métodos y timeout
async function enviarVistaPrevia(chatId, rutaJpg, captionTexto) {
  const firmado = '\\u200B' + captionTexto;
  mensajesPropios.add(firmado.trim());
  setTimeout(() => mensajesPropios.delete(firmado.trim()), 25000);

  if (!rutaJpg || !fs.existsSync(rutaJpg)) {
    return await enviar(chatId, captionTexto);
  }

  const media = MessageMedia.fromFilePath(rutaJpg);

  // Intento 1: Imagen normal con vista previa en el chat
  try {
    console.log(`📤 Enviando imagen de vista previa a ${chatId}...`);
    const res = await Promise.race([
      client.sendMessage(chatId, media, { caption: firmado, sendSeen: false }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout enviando imagen')), 18000))
    ]);
    if (res && res.id && res.id.id) idsProcesados.add(res.id.id);
    console.log('✅ Vista previa enviada con éxito.');
    return res;
  } catch (err1) {
    console.log('⚠️ Aviso al enviar imagen normal, reintentando como documento:', err1.message);
  }

  // Intento 2: Enviar como documento adjunto si WhatsApp Web rechazó la compresión de imagen
  try {
    const res2 = await Promise.race([
      client.sendMessage(chatId, media, { caption: firmado, sendMediaAsDocument: true, sendSeen: false }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout enviando doc')), 15000))
    ]);
    if (res2 && res2.id && res2.id.id) idsProcesados.add(res2.id.id);
    console.log('✅ Vista previa enviada como documento.');
    return res2;
  } catch (err2) {
    console.log('⚠️ Falló envío multimedia, enviando texto de respaldo:', err2.message);
  }

  // Intento 3: Nunca dejar al cliente sin respuesta
  return await enviar(chatId, captionTexto);
}

// ============================================================================
// DESCARGADOR MULTIMEDIA DE 4 CAPAS
// ============================================================================
function desencriptarMediaWhatsApp(encBuffer, mediaKeyBase64, tipoMedia) {
  const infoMap = {
    image: 'WhatsApp Image Keys',
    sticker: 'WhatsApp Image Keys',
    document: 'WhatsApp Document Keys',
    video: 'WhatsApp Video Keys',
    audio: 'WhatsApp Audio Keys',
    ptt: 'WhatsApp Audio Keys'
  };
  const info = infoMap[tipoMedia] || 'WhatsApp Document Keys';
  const mediaKey = Buffer.from(mediaKeyBase64, 'base64');
  const expanded = Buffer.from(crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32, 0), Buffer.from(info, 'utf8'), 112));
  const iv = expanded.subarray(0, 16);
  const cipherKey = expanded.subarray(16, 48);
  const ciphertext = encBuffer.subarray(0, encBuffer.length - 10);
  const decipher = crypto.createDecipheriv('aes-256-cbc', cipherKey, iv);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

async function descargarArchivoSeguro(msg) {
  const rawData = msg._data || {};
  const rawId = (msg.id && msg.id.id) || (rawData.id && rawData.id.id);
  if (msg.id && !msg.id._serialized) {
    const rem = (msg.id.remote && (msg.id.remote._serialized || msg.id.remote.$1)) || msg.id.remote;
    msg.id._serialized = msg.id.$1 || `${msg.id.fromMe}_${rem}_${msg.id.id}`;
  }
  const serializedId = msg.id ? msg.id._serialized : '';

  let meta = {
    directPath: rawData.directPath,
    mediaKey: rawData.mediaKey,
    type: rawData.type || msg.type,
    mimetype: rawData.mimetype || msg.mimetype,
    filename: rawData.filename || msg.filename || '',
    bodyBase64: (typeof rawData.body === 'string' && rawData.body.length > 100) ? rawData.body : null
  };

  try {
    const browserMeta = await client.pupPage.evaluate((sId, rId) => {
      const store = window.Store?.Msg;
      if (!store) return null;
      let m = store.get(sId);
      if (!m && store.getModelsArray) {
        m = store.getModelsArray().find(x => x?.id?.id === rId || x?.id?.$1 === sId || x?.id?._serialized === sId);
      }
      if (!m) return null;
      if (m.id && !m.id._serialized) m.id._serialized = m.id.$1 || sId;
      return {
        directPath: m.directPath || m.mediaData?.directPath || m._data?.directPath,
        mediaKey: m.mediaKey || m.mediaData?.mediaKey || m._data?.mediaKey,
        type: m.type || m.mediaData?.type || m._data?.type,
        mimetype: m.mimetype || m.mediaData?.mimetype || m._data?.mimetype,
        filename: m.filename || m.mediaData?.filename || m._data?.filename || '',
        bodyBase64: (typeof m.body === 'string' && m.body.length > 100) ? m.body : (typeof m._data?.body === 'string' ? m._data.body : null)
      };
    }, serializedId, rawId);
    if (browserMeta) {
      meta.directPath = meta.directPath || browserMeta.directPath;
      meta.mediaKey = meta.mediaKey || browserMeta.mediaKey;
      meta.type = meta.type || browserMeta.type;
      meta.mimetype = meta.mimetype || browserMeta.mimetype;
      meta.filename = meta.filename || browserMeta.filename;
      meta.bodyBase64 = meta.bodyBase64 || browserMeta.bodyBase64;
    }
  } catch (e) {}

  if (meta.directPath && meta.mediaKey) {
    try {
      const url = `https://mmg.whatsapp.net${meta.directPath}`;
      const res = await fetch(url, { headers: { 'User-Agent': 'WhatsApp/2.24.10.72 A' } });
      if (res.ok) {
        const arrBuf = await res.arrayBuffer();
        const decBuf = desencriptarMediaWhatsApp(Buffer.from(arrBuf), meta.mediaKey, meta.type);
        return {
          mimetype: meta.mimetype || (meta.type === 'image' ? 'image/jpeg' : 'application/octet-stream'),
          data: decBuf.toString('base64'),
          filename: meta.filename || 'archivo'
        };
      }
    } catch (e1) {}
  }

  try {
    const media = await msg.downloadMedia();
    if (media && media.data) {
      media.filename = media.filename || meta.filename || 'archivo';
      return media;
    }
  } catch (e2) {}

  try {
    const mediaBlobData = await client.pupPage.evaluate(async (sId, rId) => {
      const store = window.Store?.Msg;
      if (!store) return null;
      let m = store.get(sId);
      if (!m && store.getModelsArray) {
        m = store.getModelsArray().find(x => x?.id?.id === rId || x?.id?.$1 === sId || x?.id?._serialized === sId);
      }
      if (!m) return null;
      try {
        if (m.downloadMedia) await m.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1 });
      } catch (e) {}
      const mb = m.mediaData?.mediaBlob;
      if (mb) {
        const realBlob = mb._blob || (mb.forceToBlob ? await mb.forceToBlob() : mb);
        if (realBlob instanceof Blob) {
          return await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve({
              mimetype: m.mimetype || 'application/octet-stream',
              data: reader.result.split(',')[1],
              filename: m.filename || 'archivo'
            });
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(realBlob);
          });
        }
      }
      return null;
    }, serializedId, rawId);
    if (mediaBlobData && mediaBlobData.data) return mediaBlobData;
  } catch (e3) {}

  if (meta.bodyBase64 && (meta.type === 'image' || (meta.mimetype && meta.mimetype.includes('image')))) {
    const cleanB64 = meta.bodyBase64.replace(/^data:image\\/\\w+;base64,/, '');
    return {
      mimetype: meta.mimetype || 'image/jpeg',
      data: cleanB64,
      filename: meta.filename || 'foto.jpg'
    };
  }

  return null;
}

// ============================================================================
// GENERADOR DE PDF NATIVO EN NODE.JS (EMPAQUETA UN JPEG EN PDF CARTA EN 1 MS)
// ============================================================================
function crearPdfDesdeJpgBuffer(jpegBuffer, widthPx, heightPx, esHorizontal) {
  const pageW = esHorizontal ? 792 : 612;
  const pageH = esHorizontal ? 612 : 792;
  const contentStr = `q\\n${pageW} 0 0 ${pageH} 0 0 cm\\n/Im0 Do\\nQ\\n`;
  const contentBuf = Buffer.from(contentStr, 'ascii');

  const obj1 = Buffer.from('1 0 obj\\n<< /Type /Catalog /Pages 2 0 R >>\\nendobj\\n', 'ascii');
  const obj2 = Buffer.from('2 0 obj\\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\\nendobj\\n', 'ascii');
  const obj3 = Buffer.from(`3 0 obj\\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\\nendobj\\n`, 'ascii');
  const obj4Head = Buffer.from(`4 0 obj\\n<< /Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBuffer.length} >>\\nstream\\n`, 'ascii');
  const obj4Foot = Buffer.from('\\nendstream\\nendobj\\n', 'ascii');
  const obj4 = Buffer.concat([obj4Head, jpegBuffer, obj4Foot]);
  const obj5 = Buffer.concat([
    Buffer.from(`5 0 obj\\n<< /Length ${contentBuf.length} >>\\nstream\\n`, 'ascii'),
    contentBuf,
    Buffer.from('\\nendstream\\nendobj\\n', 'ascii')
  ]);

  const objs = [obj1, obj2, obj3, obj4, obj5];
  const header = Buffer.from('%PDF-1.4\\n%\\xFF\\xFF\\xFF\\xFF\\n', 'binary');
  const chunks = [header];
  const offsets = [];
  let currentOffset = header.length;

  for (const o of objs) {
    offsets.push(currentOffset);
    chunks.push(o);
    currentOffset += o.length;
  }

  const xrefStart = currentOffset;
  let xref = `xref\\n0 ${objs.length + 1}\\n0000000000 65535 f \\n`;
  for (const off of offsets) {
    xref += `${String(off).padStart(10, '0')} 00000 n \\n`;
  }
  xref += `trailer\\n<< /Size ${objs.length + 1} /Root 1 0 R >>\\nstartxref\\n${xrefStart}\\n%%EOF\\n`;
  chunks.push(Buffer.from(xref, 'ascii'));

  return Buffer.concat(chunks);
}

// ============================================================================
// MOTOR DOBLE DE EDICIÓN Y COLLAGES (PYTHON PIL PRIMARIO + CANVAS RESPALDO)
// ============================================================================
function crearEdicionPorDefecto() {
  return {
    layout: 'auto',          // 'auto', 'esquinas', 'collage_2x2', '2_vertical', '2_horizontal', 'repetir_4', 'repetir_2', 'unica'
    orientacion: 'vertical', // 'vertical' | 'horizontal'
    tamanoPct: 92,           // 15 a 100
    rotacion: 0,             // 0, 90, 180, 270
    brillo: 100,             // 50 a 160
    contraste: 100,          // 50 a 160
    gris: false
  };
}

function renderizarConPython(rutasImagenes, edicion, rutaPreviaJpg, rutaPdf) {
  return new Promise((resolve) => {
    const proc = execFile('python3', [PY_RENDER_SCRIPT], { timeout: 15000 }, (err, stdout) => {
      if (err || !stdout.includes('OK') || !fs.existsSync(rutaPreviaJpg) || !fs.existsSync(rutaPdf)) {
        return resolve(false);
      }
      resolve(true);
    });
    const payload = JSON.stringify({
      imagenes: rutasImagenes,
      edicion: edicion,
      out_jpg: rutaPreviaJpg,
      out_pdf: rutaPdf
    });
    proc.stdin.write(payload);
    proc.stdin.end();
  });
}

async function renderizarImagenesConVistaPrevia(rutasImagenes, edicion, idBase) {
  if (!rutasImagenes || rutasImagenes.length === 0) return { ok: false };

  const cfg = Object.assign(crearEdicionPorDefecto(), edicion || {});
  const rutaPdf = path.join(RUTA_ARCHIVOS, `temp_${idBase}.pdf`);
  const rutaPreviaJpg = path.join(RUTA_ARCHIVOS, `previa_${idBase}.jpg`);

  // MOTOR 1: Python3 + Pillow (tarda 0.2 segundos y no usa Chromium)
  const okPy = await renderizarConPython(rutasImagenes, cfg, rutaPreviaJpg, rutaPdf);
  if (okPy) {
    console.log('🎨 Diseño generado en 0.2s con Motor Python PIL.');
    return { ok: true, rutaPdf, rutaPreviaJpg };
  }

  // MOTOR 2 (Respaldo): HTML local con archivos file:// + Conversor PDF Nativo Node.js
  let page = null;
  const rutaHtmlTemp = path.join(RUTA_ARCHIVOS, `layout_${idBase}.html`);
  try {
    const esHorizontal = cfg.orientacion === 'horizontal';
    const widthPx = esHorizontal ? 1056 : 816;
    const heightPx = esHorizontal ? 816 : 1056;

    let imgs = rutasImagenes.slice();
    if (cfg.layout === 'repetir_4' && imgs.length === 1) imgs = [imgs[0], imgs[0], imgs[0], imgs[0]];
    else if (cfg.layout === 'repetir_2' && imgs.length === 1) imgs = [imgs[0], imgs[0]];

    const n = imgs.length;
    let layoutElegido = cfg.layout;
    if (layoutElegido === 'auto') {
      if (n === 1) layoutElegido = 'unica';
      else if (n === 2) layoutElegido = '2_vertical';
      else if (n <= 4) layoutElegido = 'collage_2x2';
      else layoutElegido = 'mosaico';
    }

    const filtroCss = `brightness(${cfg.brillo}%) contrast(${cfg.contraste}%) grayscale(${cfg.gris ? 100 : 0}%)`;
    const rotCss = cfg.rotacion ? `transform: rotate(${cfg.rotacion}deg);` : '';
    const escala = Math.max(15, Math.min(100, cfg.tamanoPct || 92));

    let gridCss = '';
    let itemsList = imgs;
    if (layoutElegido === 'esquinas') {
      gridCss = 'display:grid; grid-template-columns:41% 41%; grid-template-rows:41% 41%; justify-content:space-between; align-content:space-between;';
      itemsList = [imgs[0], imgs[1] || imgs[0], imgs[2] || imgs[0], imgs[3] || imgs[0]];
    } else if (layoutElegido === 'collage_2x2' || layoutElegido === 'repetir_4') {
      gridCss = 'display:grid; grid-template-columns:1fr 1fr; grid-template-rows:1fr 1fr; gap:16px;';
      itemsList = imgs.slice(0, 4);
    } else if (layoutElegido === '2_vertical' || layoutElegido === 'repetir_2') {
      gridCss = 'display:grid; grid-template-columns:1fr; grid-template-rows:1fr 1fr; gap:16px;';
      itemsList = imgs.slice(0, 2);
    } else if (layoutElegido === '2_horizontal') {
      gridCss = 'display:grid; grid-template-columns:1fr 1fr; grid-template-rows:1fr; gap:16px;';
      itemsList = imgs.slice(0, 2);
    } else {
      gridCss = 'display:grid; grid-template-columns:1fr; grid-template-rows:1fr;';
      itemsList = [imgs[0]];
    }

    const celdasHtml = itemsList.map(rutaArchivo => {
      const fileUrl = 'file://' + rutaArchivo.replace(/\\\\/g, '/');
      return `<div class="celda"><img src="${fileUrl}" style="max-width:${escala}%; max-height:${escala}%; object-fit:contain; filter:${filtroCss}; ${rotCss}" /></div>`;
    }).join('');

    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body { width: ${widthPx}px; height: ${heightPx}px; background: #fff; overflow: hidden; }
      .hoja { width: ${widthPx}px; height: ${heightPx}px; padding: 36px; ${gridCss} }
      .celda { width: 100%; height: 100%; min-width: 0; min-height: 0; display: flex; justify-content: center; align-items: center; overflow: hidden; }
    </style></head><body><div class="hoja">${celdasHtml}</div></body></html>`;

    fs.writeFileSync(rutaHtmlTemp, html, 'utf8');
    const browser = client.pupBrowser || (client.pupPage && client.pupPage.browser());
    page = await browser.newPage();
    await page.setViewport({ width: widthPx, height: heightPx, deviceScaleFactor: 1 });
    await page.goto('file://' + rutaHtmlTemp, { waitUntil: 'load', timeout: 12000 });
    const jpgBuf = await page.screenshot({ path: rutaPreviaJpg, type: 'jpeg', quality: 86 });
    await page.close();
    try { fs.unlinkSync(rutaHtmlTemp); } catch (e) {}

    const pdfBuf = crearPdfDesdeJpgBuffer(jpgBuf, widthPx, heightPx, esHorizontal);
    fs.writeFileSync(rutaPdf, pdfBuf);
    console.log('🎨 Diseño generado con Motor Local File + PDF Nativo.');
    return { ok: true, rutaPdf, rutaPreviaJpg };
  } catch (err) {
    if (page) { try { await page.close(); } catch (e) {} }
    try { if (fs.existsSync(rutaHtmlTemp)) fs.unlinkSync(rutaHtmlTemp); } catch (e) {}
    console.error('Error en renderizarImagenesConVistaPrevia:', err.message);
    return { ok: false };
  }
}

// ============================================================================
// DETECTOR DE INSTRUCCIONES DE EDICIÓN DE FOTOS Y COLLAGE
// ============================================================================
function detectarCambiosEdicionLocal(texto, edicionActual) {
  const t = texto.toLowerCase();
  const ed = Object.assign(crearEdicionPorDefecto(), edicionActual || {});
  let huboCambio = false;

  if (/(esquina|4 esquinas|cada esquina)/.test(t)) { ed.layout = 'esquinas'; huboCambio = true; }
  else if (/(collage|cuadricula|cuadrícula|2x2|4 en 1|cuatro en una|4 en una|junta|juntalas|júntalas|acomoda|acomodalas|acomódalas|diseño|vista previa)/.test(t)) {
    if (ed.layout === 'auto') ed.layout = 'collage_2x2';
    huboCambio = true;
  }
  else if (/(repite 4|4 veces|cuatro veces|4 iguales)/.test(t)) { ed.layout = 'repetir_4'; huboCambio = true; }
  else if (/(repite 2|2 veces|dos veces|2 iguales|mitad y mitad)/.test(t)) { ed.layout = 'repetir_2'; huboCambio = true; }
  else if (/(lado a lado|izquierda y derecha)/.test(t)) { ed.layout = '2_horizontal'; huboCambio = true; }
  else if (/(arriba y abajo)/.test(t)) { ed.layout = '2_vertical'; huboCambio = true; }

  if (/(horizontal|acostada|paisaje)/.test(t)) { ed.orientacion = 'horizontal'; huboCambio = true; }
  else if (/(vertical|parada)/.test(t)) { ed.orientacion = 'vertical'; huboCambio = true; }

  if (/(gira|girar|rota|rotar|chueca|voltea|voltear)/.test(t)) {
    if (/180/.test(t)) ed.rotacion = (ed.rotacion + 180) % 360;
    else ed.rotacion = (ed.rotacion + 90) % 360;
    huboCambio = true;
  }

  if (/(mas chica|más chica|mas pequeña|más pequeña|pequeña|chiquita|mitad de hoja|media hoja)/.test(t)) {
    ed.tamanoPct = 50; huboCambio = true;
  } else if (/(mas grande|más grande|toda la hoja|hoja completa|grande)/.test(t)) {
    ed.tamanoPct = 96; huboCambio = true;
  } else if (/(mediana|75%)/.test(t)) {
    ed.tamanoPct = 75; huboCambio = true;
  }

  if (/(mas brillo|más brillo|mas clara|más clara|clarita|aclarar)/.test(t)) {
    ed.brillo = Math.min(160, ed.brillo + 20); huboCambio = true;
  } else if (/(menos brillo|mas oscura|más oscura|oscurecer)/.test(t)) {
    ed.brillo = Math.max(50, ed.brillo - 20); huboCambio = true;
  }

  if (/(mas contraste|más contraste|mas marcada|más marcada)/.test(t)) {
    ed.contraste = Math.min(160, ed.contraste + 25); huboCambio = true;
  }

  if (/(normal|original|restaurar|sin filtro)/.test(t)) {
    ed.brillo = 100; ed.contraste = 100; ed.rotacion = 0; ed.tamanoPct = 92; ed.gris = false;
    huboCambio = true;
  }

  return { edicion: ed, huboCambio };
}

// ============================================================================
// CONVERSIÓN DE OFFICE Y MEDIDOR DE TINTA A COLOR ($3 a $10 MXN)
// ============================================================================
function detectarTipoArchivo(mimetype, filename) {
  const mime = (mimetype || '').toLowerCase();
  const ext = path.extname(filename || '').toLowerCase();

  if (mime.includes('pdf') || ext === '.pdf') return { categoria: 'pdf', ext: '.pdf', etiqueta: 'PDF' };
  if (mime.includes('image') || ['.jpg', '.jpeg', '.png', '.webp', '.bmp'].includes(ext)) {
    return { categoria: 'imagen', ext: '.jpg', etiqueta: 'foto' };
  }
  if (mime.includes('word') || mime.includes('officedocument.wordprocessingml') || ['.doc', '.docx', '.odt', '.rtf'].includes(ext)) {
    return { categoria: 'office', ext: ext || '.docx', etiqueta: 'Word' };
  }
  if (mime.includes('presentation') || mime.includes('powerpoint') || ['.ppt', '.pptx', '.odp'].includes(ext)) {
    return { categoria: 'office', ext: ext || '.pptx', etiqueta: 'PowerPoint' };
  }
  if (mime.includes('spreadsheet') || mime.includes('excel') || ['.xls', '.xlsx', '.ods', '.csv'].includes(ext)) {
    return { categoria: 'office', ext: ext || '.xlsx', etiqueta: 'Excel' };
  }
  if (mime.includes('text/plain') || ext === '.txt') {
    return { categoria: 'office', ext: '.txt', etiqueta: 'archivo de texto' };
  }
  return null;
}

function convertirOfficeAPdf(rutaOrigen, directorioSalida) {
  return new Promise((resolve) => {
    const cmd = `libreoffice --headless --convert-to pdf --outdir "${directorioSalida}" "${rutaOrigen}"`;
    exec(cmd, { timeout: 45000 }, (err) => {
      if (err) return resolve(null);
      const baseName = path.basename(rutaOrigen, path.extname(rutaOrigen));
      const esperado = path.join(directorioSalida, `${baseName}.pdf`);
      resolve(fs.existsSync(esperado) ? esperado : null);
    });
  });
}

function calcularPrecioPorCoberturaDeColor(porcentajeColor) {
  if (porcentajeColor < 0.25) return { precio: PRECIO_BN, nivel: 'B/N' };
  if (porcentajeColor <= 12.0) return { precio: PRECIO_COLOR_MIN, nivel: 'Color mínimo' };
  if (porcentajeColor <= 24.0) return { precio: 4.00, nivel: 'Color ligero' };
  if (porcentajeColor <= 48.0) return { precio: PRECIO_COLOR_MED, nivel: 'Medio color' };
  if (porcentajeColor <= 65.0) return { precio: 6.50, nivel: 'Color medio-alto' };
  if (porcentajeColor <= 88.0) return { precio: PRECIO_COLOR_ALTO, nivel: 'Hoja completa' };
  return { precio: PRECIO_COLOR_MAX, nivel: 'Color 100% lleno' };
}

function analizarTintaPDF(rutaPdf, numPaginasFallback = 1) {
  return new Promise((resolve) => {
    execFile(
      'gs',
      ['-q', '-sDEVICE=ppmraw', '-r45', '-o', '-', rutaPdf],
      { encoding: 'buffer', maxBuffer: 60 * 1024 * 1024, timeout: 25000 },
      (err, stdout) => {
        if (err || !stdout || stdout.length < 20) {
          return resolve({
            paginas: numPaginasFallback,
            totalColorPorJuego: numPaginasFallback * PRECIO_COLOR_MED,
            totalBNPorJuego: numPaginasFallback * PRECIO_BN,
            promedioColorPct: 35.0,
            resumenNiveles: `$${PRECIO_COLOR_MED.toFixed(2)} por hoja`
          });
        }

        let idx = 0;
        const detalles = [];
        while (idx < stdout.length) {
          if (stdout[idx] !== 0x50 || stdout[idx + 1] !== 0x36) break;
          let line1End = stdout.indexOf(0x0A, idx);
          if (line1End === -1) break;
          let pos = line1End + 1;
          while (stdout[pos] === 0x23) pos = stdout.indexOf(0x0A, pos) + 1;
          let line2End = stdout.indexOf(0x0A, pos);
          const dims = stdout.subarray(pos, line2End).toString('ascii').trim().split(/\\s+/);
          const w = parseInt(dims[0], 10), h = parseInt(dims[1], 10);
          let line3End = stdout.indexOf(0x0A, line2End + 1);
          let pixelStart = line3End + 1;
          let pixelBytes = w * h * 3;
          if (pixelStart + pixelBytes > stdout.length) break;

          let colorWeighted = 0;
          const totalPx = w * h;
          for (let p = pixelStart; p < pixelStart + pixelBytes; p += 3) {
            const r = stdout[p], g = stdout[p + 1], b = stdout[p + 2];
            if (r > 242 && g > 242 && b > 242) continue;
            const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
            if (maxC - minC > 18) {
              colorWeighted += (0.65 + 0.35 * ((255 - minC) / 255));
            }
          }

          const pctColor = Math.min(100, (colorWeighted / totalPx) * 100);
          const infoPrecio = calcularPrecioPorCoberturaDeColor(pctColor);
          detalles.push({ pctColor: Number(pctColor.toFixed(1)), precio: infoPrecio.precio, nivel: infoPrecio.nivel });
          idx = pixelStart + pixelBytes;
        }

        if (!detalles.length) {
          return resolve({
            paginas: numPaginasFallback,
            totalColorPorJuego: numPaginasFallback * PRECIO_COLOR_MED,
            totalBNPorJuego: numPaginasFallback * PRECIO_BN,
            promedioColorPct: 35.0,
            resumenNiveles: `$${PRECIO_COLOR_MED.toFixed(2)} c/u`
          });
        }

        const pags = detalles.length;
        const sumaColor = detalles.reduce((a, d) => a + d.precio, 0);
        const promPct = detalles.reduce((a, d) => a + d.pctColor, 0) / pags;
        const resumenNiveles = pags === 1
          ? `${detalles[0].nivel} (${detalles[0].pctColor}% tinta)`
          : `${promPct.toFixed(0)}% tinta prom.`;

        resolve({
          paginas: pags,
          totalColorPorJuego: sumaColor,
          totalBNPorJuego: pags * PRECIO_BN,
          promedioColorPct: Number(promPct.toFixed(1)),
          resumenNiveles
        });
      }
    );
  });
}

// ============================================================================
// CONEXIÓN A GEMINI AI + MOTOR HUMANO LOCAL
// ============================================================================
function obtenerFechaHoraActual() {
  const ahora = new Date();
  const opcionesFecha = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Mazatlan' };
  const opcionesHora = { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'America/Mazatlan' };
  return {
    fecha: ahora.toLocaleDateString('es-MX', opcionesFecha),
    hora: ahora.toLocaleTimeString('es-MX', opcionesHora)
  };
}

function extraerJsonDeTexto(texto) {
  if (!texto) return null;
  try { return JSON.parse(texto); } catch (e) {}
  const match = texto.match(/\\{[\\s\\S]*\\}/);
  if (match) {
    try { return JSON.parse(match[0]); } catch (e2) {}
  }
  return null;
}

async function llamarEndpointGemini(apiKey, promptCompleto) {
  const esVertex = apiKey.startsWith('AQ.');
  const modelos = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.0-flash-001', 'gemini-1.5-flash'];
  let ultimoError = '';

  for (const mod of modelos) {
    const endpoints = esVertex
      ? [
          `https://aiplatform.googleapis.com/v1/publishers/google/models/${mod}:generateContent?key=${apiKey}`,
          `https://generativelanguage.googleapis.com/v1beta/models/${mod}:generateContent?key=${apiKey}`
        ]
      : [
          `https://generativelanguage.googleapis.com/v1beta/models/${mod}:generateContent?key=${apiKey}`
        ];

    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: promptCompleto }] }],
            generationConfig: { temperature: 0.3 }
          })
        });

        if (!res.ok) {
          const errTxt = await res.text();
          ultimoError = `HTTP ${res.status}`;
          continue;
        }

        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (rawText) return { ok: true, texto: rawText, modelo: mod };
      } catch (e) {
        ultimoError = e.message;
      }
    }
  }
  return { ok: false, error: ultimoError || 'Clave no válida' };
}

async function probarConexionGemini() {
  const key = (config.geminiApiKey || '').trim();
  if (!key) return { ok: false, error: 'Sin API Key' };
  return await llamarEndpointGemini(key, 'Responde solo: {"ok":true}');
}

function detectarModoImpresion(texto) {
  const t = texto.toLowerCase();
  if (/(blanco y negro|\\bbn\\b|b\\/n|b y n|escala de grises)/.test(t)) return 'Blanco y Negro';
  if (/(\\bcolor\\b|a color|colores)/.test(t)) return 'Color';
  if (t.trim() === '1') return 'Blanco y Negro';
  if (t.trim() === '2') return 'Color';
  return null;
}

function detectarCantidadCopias(texto, modoYaDetectado) {
  const t = texto.toLowerCase().trim();
  const mapa = {
    'una': 1, 'un juego': 1, 'una copia': 1, 'un tanto': 1, 'solo una': 1, 'nomas una': 1, 'nomás una': 1,
    'dos': 2, 'dos copias': 2, 'dos juegos': 2,
    'tres': 3, 'tres copias': 3, 'tres juegos': 3,
    'cuatro': 4, 'cinco': 5, 'seis': 6, 'siete': 7, 'ocho': 8, 'nueve': 9, 'diez': 10
  };
  for (const [k, v] of Object.entries(mapa)) {
    if (new RegExp(`\\\\b${k}\\\\b`, 'i').test(t)) return v;
  }
  const mExp = t.match(/(\\d+)\\s*(copia|copias|juego|juegos|tanto|tantos|hoja|hojas)/);
  if (mExp) return parseInt(mExp[1], 10);
  if (/^\\d+$/.test(t) && !modoYaDetectado) {
    const n = parseInt(t, 10);
    if (n >= 1 && n <= 500) return n;
  }
  return null;
}

function respuestaHumanaLocal(mensajeUsuario, sesionActiva, recienSubioArchivo) {
  const t = mensajeUsuario.toLowerCase().trim();
  const { fecha, hora } = obtenerFechaHoraActual();

  if (/(que hora|qué hora|que dia|qué día|fecha de hoy|chatear conmigo)/.test(t)) {
    return {
      respuesta: `¡Claro! Hoy es *${fecha}* y son las *${hora}*. 😊 ¿En qué te ayudo?`,
      modo: null, copias: null, listo: false
    };
  }

  if (/(editar|edicion|edición|collage|esquina|acomodar|juntar|varias fotos|4 imagenes|4 imágenes|rotar|tamaño)/.test(t) && !recienSubioArchivo && !sesionActiva) {
    let layoutPref = 'collage_2x2';
    if (/(esquina|4 esquinas|cada esquina)/.test(t)) layoutPref = 'esquinas';
    return {
      respuesta: `¡Sí, claro! 😊 Mándame las imágenes por aquí. Yo las acomodo en la hoja, te envío la *vista previa* en foto para que veas cómo queda y, si te gusta, la imprimimos.`,
      modo: null, copias: null, listo: false, layoutPreferido: layoutPref
    };
  }

  if (sesionActiva) {
    const modoDet = detectarModoImpresion(t);
    if (modoDet && !recienSubioArchivo) sesionActiva.modo = modoDet;
    const copiasDet = !recienSubioArchivo ? detectarCantidadCopias(t, !!modoDet) : null;
    if (copiasDet) sesionActiva.copias = copiasDet;

    if (/(asi esta bien|así está bien|asi mero|así mero|me gusta|imprimel|imprímel|listo|perfecto|si|sí)/.test(t)) {
      if (sesionActiva.modo && !sesionActiva.copias) sesionActiva.copias = 1;
    }

    if (sesionActiva.modo && sesionActiva.copias) {
      return {
        respuesta: `¡Sale! Queda en *${sesionActiva.modo}* (${sesionActiva.copias} copia/s).`,
        modo: sesionActiva.modo,
        copias: sesionActiva.copias,
        listo: true
      };
    }

    const pags = sesionActiva.paginas;
    const cBN = sesionActiva.costoBN.toFixed(2);
    const cCol = sesionActiva.costoColor.toFixed(2);

    if (recienSubioArchivo) {
      return {
        respuesta: `¡Listo! Recibí tu ${sesionActiva.etiqueta} (*${pags} pág*).\nSale en *$${cBN} en B/N* o *$${cCol} a color*.\n\n¿En *blanco y negro* o *color*, y *cuántas copias*?`,
        modo: sesionActiva.modo, copias: sesionActiva.copias, listo: false
      };
    }

    if (sesionActiva.modo && !sesionActiva.copias) {
      return {
        respuesta: `Va en *${sesionActiva.modo}*. 👌 ¿Cuántas copias necesitas?`,
        modo: sesionActiva.modo, copias: null, listo: false
      };
    }

    if (!sesionActiva.modo && sesionActiva.copias) {
      return {
        respuesta: `Sale, *${sesionActiva.copias} copia(s)*. ¿En *blanco y negro* ($${cBN}) o a *color* ($${cCol})?`,
        modo: null, copias: sesionActiva.copias, listo: false
      };
    }

    return {
      respuesta: `¿Lo imprimimos en *blanco y negro* ($${cBN}) o a *color* ($${cCol}), y cuántas copias? _(O dime si quieres editarle algo más)_ 😊`,
      modo: null, copias: null, listo: false
    };
  }

  if (/(precio|cuanto|cuánto|a como|a cómo|costo|cobran)/.test(t)) {
    return {
      respuesta: `La hoja en *B/N está a $2.00* y a *color de $3.00 a $8.00* según cuánto color lleve. Pásame tu archivo o fotos y te cotizo al instante. 😊`,
      modo: null, copias: null, listo: false
    };
  }

  if (/(horario|abren|cierran|abierto)/.test(t)) {
    return {
      respuesta: `Abrimos de *${HORARIO}*. Cuando gustes pásame tus archivos por aquí.`,
      modo: null, copias: null, listo: false
    };
  }

  return {
    respuesta: `¡Hola! 👋 Pásame tu archivo (*PDF, Word, PowerPoint, Excel o Fotos*) para cotizar o armar tu diseño. ¿En qué te ayudo?`,
    modo: null, copias: null, listo: false
  };
}

async function consultarIA(chatId, mensajeUsuario, sesionActiva, recienSubioArchivo = false) {
  if (!historialChat[chatId]) historialChat[chatId] = [];
  historialChat[chatId].push({ role: 'Cliente', content: mensajeUsuario });
  if (historialChat[chatId].length > 8) historialChat[chatId].shift();

  const { fecha, hora } = obtenerFechaHoraActual();
  const estadoTexto = sesionActiva
    ? `El cliente TIENE un archivo activo (${sesionActiva.etiqueta}, ${sesionActiva.paginas} hoja/s).
       - Precio en Blanco y Negro: $${sesionActiva.costoBN.toFixed(2)} MXN.
       - Precio a Color: $${sesionActiva.costoColor.toFixed(2)} MXN (${sesionActiva.resumenColor}).
       - Modo elegido: ${sesionActiva.modo || 'Aún no dice'}.
       - Copias elegidas: ${sesionActiva.copias || 'Aún no dice'}.`
    : `El cliente aún NO ha enviado archivo.`;

  const promptCompleto = `Eres "${NOMBRE_BOT}", una persona real, amable y muy breve que atiende el WhatsApp de "${NOMBRE_NEGOCIO}" en Ciudad Demo.
Fecha y hora actual: ${fecha}, ${hora}. Horario: ${HORARIO}.
Precios: B/N $2.00 MXN. Color de $3.00 a $8.00 MXN según cobertura de tinta.
SÍ puedes editar fotos y armar collages (4 esquinas, 2x2, 2 por hoja, girar, tamaño, brillo) y enviar vista previa.
Sé MUY BREVE (1 a 2 renglones).
ESTADO: ${estadoTexto}
HISTORIAL:
${historialChat[chatId].map(h => `${h.role}: ${h.content}`).join('\\n')}
Responde SOLO en JSON:
{"respuesta":"texto corto","modo":"Blanco y Negro"|"Color"|null,"copias":numero_o_null,"listo":booleano,"edicion":{"aplicar":booleano,"layout":"esquinas"|"collage_2x2"|"2_vertical"|"2_horizontal"|"repetir_4"|"unica"|null,"orientacion":"vertical"|"horizontal"|null,"tamanoPct":numero_o_null,"rotarGrados":0|90|180|270|null}}`;

  const apiKey = (config.geminiApiKey || '').trim();
  if (apiKey) {
    const resIA = await llamarEndpointGemini(apiKey, promptCompleto);
    if (resIA.ok) {
      const parsed = extraerJsonDeTexto(resIA.texto);
      if (parsed && parsed.respuesta) {
        historialChat[chatId].push({ role: 'Asistente', content: parsed.respuesta });
        return parsed;
      }
    }
  }

  const localRes = respuestaHumanaLocal(mensajeUsuario, sesionActiva, recienSubioArchivo);
  historialChat[chatId].push({ role: 'Asistente', content: localRes.respuesta });
  return localRes;
}

// ============================================================================
// GRUPO DE CAJA E IMPRESORA CUPS
// ============================================================================
function verificarImpresoraEnCUPS(nombre) {
  return new Promise(resolve => exec(`lpstat -p "${nombre}"`, err => resolve(!err)));
}

async function elegirImpresoraParaOrden(orden) {
  if (orden.modo === 'Color') {
    const existeEpson = await verificarImpresoraEnCUPS(config.impresoraColor);
    if (existeEpson) return { impresora: config.impresoraColor, avisoFallback: null };
    return {
      impresora: config.impresoraBN,
      avisoFallback: `_(Nota: Salió en "${config.impresoraBN}" porque "${config.impresoraColor}" aún no está conectada)_`
    };
  }
  return { impresora: config.impresoraBN, avisoFallback: null };
}

async function manejarGrupoCaja(msg, texto) {
  const t = texto.trim();
  const tLow = t.toLowerCase();

  if (tLow === '!caja' || tLow === 'caja') {
    config.grupoCaja = msg.from;
    guardarConfig();
    await enviar(msg.from, `✅ *Caja vinculada con ${NOMBRE_BOT}.* Envía el *código de 4 dígitos* para imprimir.`);
    return;
  }

  if (tLow === '!testia') {
    const r = await probarConexionGemini();
    if (r.ok) {
      await enviar(msg.from, `✅ *Gemini AI está conectado* (Modelo: *${r.modelo}*).`);
    } else {
      await enviar(msg.from, `⚠️ *Google rechazó la clave actual (${r.error}).*\nEl bot está usando su *Motor Inteligente Local* sin fallos.\nSi quieres activar Gemini Cloud, crea una clave que empiece con *AIzaSy...* en *aistudio.google.com/app/apikey* y envíala con \`!apikey AIzaSy...\``);
    }
    return;
  }

  if (tLow === '!solobn') {
    config.colorDisponible = false; guardarConfig();
    await enviar(msg.from, `⚪ Modo *Solo Blanco y Negro* activado.`);
    return;
  }

  if (tLow === '!color') {
    config.colorDisponible = true; guardarConfig();
    await enviar(msg.from, `🎨 Modo *Color* activado ($3 a $10 MXN según cobertura).`);
    return;
  }

  if (tLow.startsWith('!impresoracolor ')) {
    config.impresoraColor = t.substring('!impresoracolor '.length).trim();
    guardarConfig();
    await enviar(msg.from, `🖨️🎨 Impresora Color configurada: *${config.impresoraColor}*`);
    return;
  }

  if (tLow === 'pendientes' || tLow === 'lista') {
    const codigos = Object.keys(ordenes);
    if (!codigos.length) return await enviar(msg.from, `📭 Sin pedidos pendientes.`);
    let r = `📋 *PENDIENTES (${codigos.length}):*\\n`;
    for (const pin of codigos) {
      const o = ordenes[pin];
      r += `• *#${pin}*: ${o.paginas} pág × ${o.copias} (${o.modo}) ➔ *$${o.total.toFixed(2)}*\\n`;
    }
    await enviar(msg.from, r);
    return;
  }

  if (/^\\d{4}$/.test(tLow)) {
    const pin = tLow;
    if (!config.grupoCaja) { config.grupoCaja = msg.from; guardarConfig(); }
    if (!ordenes[pin]) return await enviar(msg.from, `❌ El código *${pin}* no existe o ya se imprimió.`);

    const orden = ordenes[pin];
    const sel = await elegirImpresoraParaOrden(orden);
    const colorOpt = (orden.modo === 'Blanco y Negro' || sel.avisoFallback) ? '-o ColorModel=Gray' : '';
    const cmd = `lp -d "${sel.impresora}" -n ${orden.copias} -o fit-to-page ${colorOpt} "${orden.archivo}"`;

    await enviar(msg.from, `🖨️ *Imprimiendo #${pin}* (${orden.paginas} pág × ${orden.copias} en ${orden.modo}) | Cobrado: *$${orden.total.toFixed(2)} MXN*${sel.avisoFallback ? '\\n' + sel.avisoFallback : ''}`);

    exec(cmd, async (err) => {
      if (err) return await enviar(msg.from, `⚠️ Error de impresora en #${pin}. Verifica que *${sel.impresora}* esté encendida.`);
      if (orden.cliente) {
        try { await enviar(orden.cliente, `🖨️ *¡Tu pedido #${pin} ya se está imprimiendo!* Pasa al mostrador por tus hojas. ¡Gracias! 😊`); } catch (e) {}
      }
      const rutaTemp = orden.archivo;
      delete ordenes[pin];
      guardarOrdenes();
      setTimeout(() => { try { if (fs.existsSync(rutaTemp)) fs.unlinkSync(rutaTemp); } catch (e) {} }, 60000);
    });
  }
}

// ============================================================================
// PROCESAMIENTO SEGURO DE ÁLBUM DE FOTOS / COLLAGES (CON TRY-CATCH TOTAL)
// ============================================================================
async function procesarAlbumImagenes(chatId) {
  try {
    const dataAlbum = colaAlbum[chatId];
    if (!dataAlbum || !dataAlbum.mensajes.length) return;
    const listaMsgs = dataAlbum.mensajes.slice();
    const textoAcumulado = dataAlbum.texto || '';
    delete colaAlbum[chatId];

    const nuevasRutas = [];
    for (let i = 0; i < listaMsgs.length; i++) {
      const m = listaMsgs[i];
      const media = await descargarArchivoSeguro(m);
      if (media && media.data) {
        const rutaImg = path.join(RUTA_ARCHIVOS, `img_${Date.now()}_${i}.jpg`);
        fs.writeFileSync(rutaImg, Buffer.from(media.data, 'base64'));
        nuevasRutas.push(rutaImg);
      }
    }

    if (nuevasRutas.length === 0) {
      await enviar(chatId, `⚠️ No pude descargar tus imágenes. ¿Me las podrías reenviar por favor?`);
      return;
    }

    let sesion = sesiones[chatId];
    if (!sesion || !sesion.esImagenEditable) {
      sesion = {
        esImagenEditable: true,
        imagenes: [],
        edicion: crearEdicionPorDefecto(),
        archivo: null,
        rutaPrevia: null,
        paginas: 1,
        etiqueta: 'diseño',
        costoBN: PRECIO_BN,
        costoColor: PRECIO_COLOR_MED,
        resumenColor: '',
        modo: null,
        copias: null
      };
      sesiones[chatId] = sesion;
    }

    // Si el cliente había pedido "una en cada esquina" o "collage" antes de mandar las fotos
    if (preferenciasDiseno[chatId]) {
      sesion.edicion.layout = preferenciasDiseno[chatId];
      delete preferenciasDiseno[chatId];
    }

    sesion.imagenes.push(...nuevasRutas);
    if (sesion.imagenes.length > 8) sesion.imagenes = sesion.imagenes.slice(-8);

    if (textoAcumulado.trim()) {
      const det = detectarCambiosEdicionLocal(textoAcumulado, sesion.edicion);
      sesion.edicion = det.edicion;
    }

    const idBase = Date.now().toString().slice(-6);
    const render = await renderizarImagenesConVistaPrevia(sesion.imagenes, sesion.edicion, idBase);
    if (!render.ok) {
      await enviar(chatId, `⚠️ Hubo un detalle al armar la vista previa. ¿Podrías intentar enviarme las fotos de nuevo?`);
      return;
    }

    if (sesion.archivo && fs.existsSync(sesion.archivo)) { try { fs.unlinkSync(sesion.archivo); } catch (e) {} }
    if (sesion.rutaPrevia && fs.existsSync(sesion.rutaPrevia)) { try { fs.unlinkSync(sesion.rutaPrevia); } catch (e) {} }

    sesion.archivo = render.rutaPdf;
    sesion.rutaPrevia = render.rutaPreviaJpg;
    sesion.etiqueta = sesion.imagenes.length > 1 ? `collage (${sesion.imagenes.length} fotos)` : 'foto';

    const tinta = await analizarTintaPDF(sesion.archivo, 1);
    sesion.paginas = 1;
    sesion.costoBN = tinta.totalBNPorJuego;
    sesion.costoColor = tinta.totalColorPorJuego;
    sesion.resumenColor = tinta.resumenNiveles;

    const caption = `✨ *Aquí tienes la vista previa de tu ${sesion.etiqueta}*\n` +
                    `💰 *Blanco y Negro:* $${sesion.costoBN.toFixed(2)} | *Color:* $${sesion.costoColor.toFixed(2)} _(${sesion.resumenColor})_\n\n` +
                    `¿Te gusta cómo quedó o quieres cambiarle algo (ej. *"una en cada esquina"*, *"más chica"*, *"girar"*, *"horizontal"*)?\n` +
                    `👉 Si ya te gusta, dime si la quieres en *B/N o Color* y *cuántas copias*.`;

    await enviarVistaPrevia(chatId, sesion.rutaPrevia, caption);
  } catch (err) {
    console.error('Error en procesarAlbumImagenes:', err);
    try { await enviar(chatId, `⚠️ Ocurrió un detalle procesando las fotos. Intenta de nuevo por favor.`); } catch (e) {}
  }
}

// ============================================================================
// PROCESADOR PRINCIPAL DE MENSAJES
// ============================================================================
async function procesarMensaje(msg) {
  try {
    if (!msg || msg.isStatus || msg.from === 'status@broadcast') return;
    if (msg.timestamp && msg.timestamp < INICIO_BOT - 10) return;

    const msgIdShort = msg.id && msg.id.id;
    if (msgIdShort && idsProcesados.has(msgIdShort)) return;
    if (msgIdShort) {
      idsProcesados.add(msgIdShort);
      setTimeout(() => idsProcesados.delete(msgIdShort), 30000);
    }

    const texto = (msg.body || '').trim();
    if (texto.startsWith('\\u200B') || mensajesPropios.has(texto)) return;

    if (texto.startsWith('!apikey ')) {
      const nuevaKey = texto.replace('!apikey ', '').trim();
      config.geminiApiKey = nuevaKey;
      guardarConfig();
      const prueba = await probarConexionGemini();
      if (prueba.ok) {
        await enviar(msg.from, `🔑 *API Key conectada con éxito* (Modelo: *${prueba.modelo}*).`);
      } else {
        await enviar(msg.from, `⚠️ Clave guardada, pero Google reportó: \`${prueba.error}\`.\nEl *Motor Humano Local* seguirá respondiendo sin interrupciones.`);
      }
      return;
    }

    if (msg.from.endsWith('@g.us')) {
      await manejarGrupoCaja(msg, texto);
      return;
    }

    if (msg.fromMe && msg.to !== msg.from) return;

    const chatId = msg.from;
    const tLow = texto.toLowerCase();

    if (tLow === 'cancelar' || tLow === 'reiniciar' || tLow === 'limpiar') {
      if (sesiones[chatId]) {
        if (sesiones[chatId].archivo) { try { fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {} }
        if (sesiones[chatId].rutaPrevia) { try { fs.unlinkSync(sesiones[chatId].rutaPrevia); } catch (e) {} }
        if (sesiones[chatId].imagenes) {
          for (const p of sesiones[chatId].imagenes) { try { fs.unlinkSync(p); } catch (e) {} }
        }
      }
      delete sesiones[chatId];
      delete preferenciasDiseno[chatId];
      delete colaAlbum[chatId];
      await enviar(chatId, `🔄 Sesión limpia. Mándame tus fotos o documentos cuando gustes.`);
      return;
    }

    // 1. SI EL CLIENTE ENVÍA UN ARCHIVO O IMAGEN
    if (msg.hasMedia) {
      const rawMime = (msg._data && msg._data.mimetype) || msg.mimetype || '';
      const rawFile = (msg._data && msg._data.filename) || msg.filename || '';
      const esImagenDirecta = msg.type === 'image' || rawMime.includes('image') || /\\.(jpg|jpeg|png|webp)$/i.test(rawFile);

      // Si es una IMAGEN: encolar primero (antes de descargar) para agrupar varias fotos sin condiciones de carrera
      if (esImagenDirecta) {
        const esPrimeraDelLote = !colaAlbum[chatId];
        if (esPrimeraDelLote) {
          colaAlbum[chatId] = { mensajes: [], texto: '', timer: null };
        }
        colaAlbum[chatId].mensajes.push(msg);
        if (texto) colaAlbum[chatId].texto += ' ' + texto;

        if (esPrimeraDelLote) {
          await enviar(chatId, `⏳ _Recibiendo imagen(es) y armando tu vista previa..._`);
        }

        if (colaAlbum[chatId].timer) clearTimeout(colaAlbum[chatId].timer);
        colaAlbum[chatId].timer = setTimeout(() => procesarAlbumImagenes(chatId), 2600);
        return;
      }

      // Si es un documento (PDF, Word, PowerPoint, Excel)
      const media = await descargarArchivoSeguro(msg);
      if (!media || !media.data) {
        await enviar(chatId, `⚠️ No se pudo descargar tu archivo, ¿me lo reenvías porfa?`);
        return;
      }

      const infoTipo = detectarTipoArchivo(media.mimetype, media.filename);
      if (!infoTipo) {
        await enviar(chatId, `⚠️ Envíame tu archivo en *PDF, Word, PowerPoint, Excel o Foto (JPG/PNG)*.`);
        return;
      }

      // Si mandó una imagen como documento adjunto
      if (infoTipo.categoria === 'imagen') {
        if (!colaAlbum[chatId]) colaAlbum[chatId] = { mensajes: [], texto: '', timer: null };
        colaAlbum[chatId].mensajes.push(msg);
        if (texto) colaAlbum[chatId].texto += ' ' + texto;
        if (colaAlbum[chatId].timer) clearTimeout(colaAlbum[chatId].timer);
        colaAlbum[chatId].timer = setTimeout(() => procesarAlbumImagenes(chatId), 1500);
        return;
      }

      const idTemp = Date.now().toString().slice(-6);
      const rutaOrig = path.join(RUTA_ARCHIVOS, `orig_${idTemp}${infoTipo.ext}`);
      fs.writeFileSync(rutaOrig, Buffer.from(media.data, 'base64'));

      let rutaPdfFinal = rutaOrig;
      if (infoTipo.categoria === 'office') {
        await enviar(chatId, `⏳ _Convirtiendo tu ${infoTipo.etiqueta} y calculando hojas..._`);
        const conv = await convertirOfficeAPdf(rutaOrig, RUTA_ARCHIVOS);
        try { fs.unlinkSync(rutaOrig); } catch (e) {}
        if (!conv) {
          await enviar(chatId, `⚠️ No pude abrir ese ${infoTipo.etiqueta}. ¿Podrías guardarlo como PDF y enviármelo?`);
          return;
        }
        rutaPdfFinal = path.join(RUTA_ARCHIVOS, `temp_${idTemp}.pdf`);
        fs.renameSync(conv, rutaPdfFinal);
      }

      let pagsFallback = 1;
      try {
        const dPdf = await pdf(fs.readFileSync(rutaPdfFinal));
        pagsFallback = (dPdf && dPdf.numpages) ? dPdf.numpages : 1;
      } catch (e) {}

      const tinta = await analizarTintaPDF(rutaPdfFinal, pagsFallback);

      if (sesiones[chatId] && sesiones[chatId].archivo && fs.existsSync(sesiones[chatId].archivo)) {
        try { fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {}
      }

      sesiones[chatId] = {
        esImagenEditable: false,
        archivo: rutaPdfFinal,
        paginas: tinta.paginas,
        etiqueta: infoTipo.etiqueta,
        costoBN: tinta.totalBNPorJuego,
        costoColor: tinta.totalColorPorJuego,
        resumenColor: tinta.resumenNiveles,
        modo: null,
        copias: null
      };

      const resIA = await consultarIA(chatId, texto || `Acabo de enviar un ${infoTipo.etiqueta}`, sesiones[chatId], true);
      if (resIA.modo) sesiones[chatId].modo = resIA.modo;
      if (resIA.copias) sesiones[chatId].copias = resIA.copias;

      if (resIA.listo && sesiones[chatId].modo && sesiones[chatId].copias) {
        await finalizarOrden(chatId, sesiones[chatId]);
        return;
      }

      await enviar(chatId, resIA.respuesta);
      return;
    }

    // 2. SI EL CLIENTE ENVÍA TEXTO
    if (texto.length > 0) {
      // Si el cliente escribe mientras todavía se están recibiendo sus fotos en colaAlbum, guardamos su instrucción en colaAlbum
      if (colaAlbum[chatId]) {
        colaAlbum[chatId].texto += ' ' + texto;
        return;
      }

      const sesion = sesiones[chatId] || null;

      // Si tiene una sesión de fotos activa con imágenes reales ya cargadas
      if (sesion && sesion.esImagenEditable && sesion.imagenes && sesion.imagenes.length > 0) {
        const cambioLocal = detectarCambiosEdicionLocal(texto, sesion.edicion);
        const resIA = await consultarIA(chatId, texto, sesion, false);

        let aplicarEdicion = cambioLocal.huboCambio;
        if (resIA.edicion && resIA.edicion.aplicar) {
          aplicarEdicion = true;
          const edIA = resIA.edicion;
          if (edIA.layout) cambioLocal.edicion.layout = edIA.layout;
          if (edIA.orientacion) cambioLocal.edicion.orientacion = edIA.orientacion;
          if (edIA.tamanoPct) cambioLocal.edicion.tamanoPct = edIA.tamanoPct;
          if (typeof edIA.rotarGrados === 'number' && edIA.rotarGrados > 0) {
            cambioLocal.edicion.rotacion = (cambioLocal.edicion.rotacion + edIA.rotarGrados) % 360;
          }
        }

        if (aplicarEdicion) {
          await enviar(chatId, `🎨 _Aplicando ajuste y generando tu vista previa..._`);
          sesion.edicion = cambioLocal.edicion;
          const idBase = Date.now().toString().slice(-6);
          const nuevoRender = await renderizarImagenesConVistaPrevia(sesion.imagenes, sesion.edicion, idBase);
          if (nuevoRender.ok) {
            if (sesion.archivo && fs.existsSync(sesion.archivo)) { try { fs.unlinkSync(sesion.archivo); } catch (e) {} }
            if (sesion.rutaPrevia && fs.existsSync(sesion.rutaPrevia)) { try { fs.unlinkSync(sesion.rutaPrevia); } catch (e) {} }
            sesion.archivo = nuevoRender.rutaPdf;
            sesion.rutaPrevia = nuevoRender.rutaPreviaJpg;

            const tinta = await analizarTintaPDF(sesion.archivo, 1);
            sesion.costoBN = tinta.totalBNPorJuego;
            sesion.costoColor = tinta.totalColorPorJuego;
            sesion.resumenColor = tinta.resumenNiveles;

            const cap = `✨ *Así queda con el ajuste*\n` +
                        `💰 *B/N:* $${sesion.costoBN.toFixed(2)} | *Color:* $${sesion.costoColor.toFixed(2)}\n\n` +
                        `¿Te gusta así para imprimirlo o le movemos otra cosa? (Dime *B/N o Color* y *cuántas copias*)`;
            await enviarVistaPrevia(chatId, sesion.rutaPrevia, cap);
            return;
          }
        }

        if (resIA.modo) sesion.modo = resIA.modo;
        if (resIA.copias) sesion.copias = resIA.copias;

        if ((resIA.listo || (sesion.modo && sesion.copias)) && sesion.archivo && fs.existsSync(sesion.archivo)) {
          await finalizarOrden(chatId, sesion);
          return;
        }

        await enviar(chatId, resIA.respuesta);
        return;
      }

      // Conversación general o antes de subir archivos
      const resIA = await consultarIA(chatId, texto, sesion, false);

      // Si el cliente pidió "una en cada esquina" o "collage" antes de enviar las fotos, guardamos su preferencia sin crear una sesión vacía
      if (!sesion && (resIA.layoutPreferido || /(esquina|collage)/.test(tLow))) {
        preferenciasDiseno[chatId] = /(esquina)/.test(tLow) ? 'esquinas' : 'collage_2x2';
      }

      if (sesion && sesion.archivo && fs.existsSync(sesion.archivo)) {
        if (resIA.modo) sesion.modo = resIA.modo;
        if (resIA.copias) sesion.copias = resIA.copias;
        if (resIA.listo || (sesion.modo && sesion.copias)) {
          await finalizarOrden(chatId, sesion);
          return;
        }
      }

      await enviar(chatId, resIA.respuesta);
    }
  } catch (err) {
    console.error('Error en procesarMensaje:', err);
  }
}

async function finalizarOrden(chatId, sesion) {
  if (!sesion || !sesion.archivo || !fs.existsSync(sesion.archivo)) {
    await enviar(chatId, `⚠️ Primero envíame las fotos o el archivo que deseas imprimir por favor.`);
    return;
  }

  const modo = sesion.modo || 'Blanco y Negro';
  const copias = sesion.copias || 1;
  const costoPorJuego = modo === 'Blanco y Negro' ? sesion.costoBN : sesion.costoColor;
  const totalHojas = sesion.paginas * copias;
  const totalPrecio = costoPorJuego * copias;

  let pin;
  do {
    pin = Math.floor(1000 + Math.random() * 9000).toString();
  } while (ordenes[pin]);

  const rutaFinal = path.join(RUTA_ARCHIVOS, `${pin}_impresion.pdf`);
  fs.renameSync(sesion.archivo, rutaFinal);
  if (sesion.rutaPrevia && fs.existsSync(sesion.rutaPrevia)) {
    try { fs.unlinkSync(sesion.rutaPrevia); } catch (e) {}
  }
  if (sesion.imagenes) {
    for (const p of sesion.imagenes) { try { fs.unlinkSync(p); } catch (e) {} }
  }

  ordenes[pin] = {
    pin,
    cliente: chatId,
    archivo: rutaFinal,
    etiqueta: sesion.etiqueta,
    paginas: sesion.paginas,
    copias,
    totalHojas,
    modo,
    detalleTinta: modo === 'Color' ? sesion.resumenColor : `$${PRECIO_BN.toFixed(2)} c/u`,
    total: totalPrecio,
    fecha: new Date().toLocaleString('es-MX')
  };
  guardarOrdenes();
  delete sesiones[chatId];
  delete historialChat[chatId];

  const msgCliente = `✅ *¡Listo! Pedido registrado*\n` +
    `• *Trabajo:* ${sesion.etiqueta} (${sesion.paginas} hoja × ${copias} copia/s en *${modo}*)\n` +
    `💰 *Total a pagar:* *$${totalPrecio.toFixed(2)} MXN*\n\n` +
    `🔢 *CÓDIGO DE CAJA:* *${pin}*\n` +
    `_(Dilo en mostrador al pagar para que salgan tus hojas)_`;

  await enviar(chatId, msgCliente);

  if (config.grupoCaja) {
    try {
      await enviar(config.grupoCaja,
        `🔔 *PEDIDO #${pin}* | *${modo}*\n` +
        `📄 ${sesion.etiqueta}: ${sesion.paginas} pág × ${copias} copia(s)\n` +
        `💰 *COBRAR: $${totalPrecio.toFixed(2)} MXN*\n` +
        `👉 _Envía *${pin}* para imprimir._`
      );
    } catch (e) {}
  }
}

client.on('message', procesarMensaje);
client.on('message_create', (msg) => {
  if (msg.fromMe && ((msg.from && msg.from.endsWith('@g.us')) || (msg.to === msg.from))) {
    procesarMensaje(msg);
  }
});

client.initialize();
"""

with open("bot.js", "w", encoding="utf-8") as f:
    f.write(bot_v6_code)

print("bot.js v6 generated successfully. Size:", len(bot_v6_code))
