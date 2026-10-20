// ============================================================================
// BOT2 - ASISTENTE HUMANO DE IMPRESIONES CON GEMINI AI (ESTABLE Y DIRECTO)
// - Imagenes: Pregunta tamano (Completa, Media, Cuarto, Credencial) y escala el PDF
// - Documentos (PDF/Office): Se salta la pregunta del tamano
// - Copias: 1 por defecto sin preguntar (soporta pedir N copias o copias de pagina X)
// - Impresoras: Bloqueo estricto (nunca cambia entre Color y B/N sin permiso)
// ============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec, execFile } = require('child_process');

// --- PROTECCION GLOBAL CONTRA CAIDAS O REINICIOS INESPERADOS ---
process.on('uncaughtException', (err) => {
  console.error('⚠️ [ blindaje ] Excepcion capturada (el bot sigue activo):', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [ blindaje ] Promesa rechazada capturada (el bot sigue activo):', reason);
});

// --- PARCHE AUTOMATICO PARA WHATSAPP-WEB.JS ---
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

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const pdf = require('pdf-page-counter');

// ================= CONFIGURACION DEL NEGOCIO (BOT2) =================
const NOMBRE_BOT = 'Bot2';
const NOMBRE_NEGOCIO = 'Jr Software / Papeleria y Ciber';
const HORARIO = 'Lunes a Domingo de 8:00 AM a 9:00 PM';

const GEMINI_API_KEY_NATIVA = process.env.GEMINI_API_KEY || '';

const IMPRESORA_BN_DEFAULT = 'M337x-387x-407x-Series'; // Samsung Laser (B/N)
const IMPRESORA_COLOR_DEFAULT = 'Epson_Color';          // Epson EcoTank (Color)

const PRECIO_BN = 2.00;         // Hoja en Blanco y Negro
const PRECIO_COLOR_MIN = 3.00;  // Color minimo (<=10% cobertura)
const PRECIO_COLOR_MED = 5.00;  // Media hoja de color (22%-42% cobertura)
const PRECIO_COLOR_ALTO = 8.00; // Hoja completa con margen normal (60%-85% cobertura)
const PRECIO_COLOR_MAX = 10.00; // Hoja 100% saturada sin margenes (>85% cobertura)
// ====================================================================

const RUTA_ARCHIVOS = path.join(__dirname, 'archivos');
const DB_FILE = path.join(__dirname, 'ordenes.json');
const VENTAS_FILE = path.join(__dirname, 'ventas.json');
const CONFIG_FILE = path.join(__dirname, 'config.json');
const PY_IMG_PDF_SCRIPT = path.join(__dirname, 'img_to_pdf.py');

if (!fs.existsSync(RUTA_ARCHIVOS)) fs.mkdirSync(RUTA_ARCHIVOS, { recursive: true });

// Script en Python para acomodar imagenes en hoja Carta al tamano exacto pedido por el cliente
const codigoPythonImgAPdf = [
  'import sys, json',
  'from PIL import Image, ImageOps, ImageEnhance',
  '',
  'def aplicar_filtro_escaner(im):',
  '    gris = im.convert("L")',
  '    gris = ImageOps.autocontrast(gris, cutoff=2)',
  '    tabla = [255 if i > 195 else int((i / 195.0) * 210) for i in range(256)]',
  '    limpia = gris.point(tabla)',
  '    return ImageEnhance.Contrast(limpia.convert("RGB")).enhance(1.35)',
  '',
  'def main():',
  '    data = json.loads(sys.stdin.read())',
  '    img_paths = data["imagenes"]',
  '    out_pdf = data["out_pdf"]',
  '    tamano = data.get("tamano", "completa")',
  '    escaner = data.get("escaner", False)',
  '    paginas = []',
  '    resample_mode = getattr(Image, "Resampling", Image).LANCZOS',
  '    margin = 65',
  '',
  '    if len(img_paths) == 2 and tamano in ("credencial", "media"):',
  '        W, H = 1275, 1650',
  '        hoja = Image.new("RGB", (W, H), (255, 255, 255))',
  '        y_offsets = [margin + 40, (H // 2) + 20]',
  '        for idx, p in enumerate(img_paths):',
  '            im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")',
  '            if escaner:',
  '                im = aplicar_filtro_escaner(im)',
  '            if tamano == "credencial":',
  '                max_w, max_h = (510, 325) if im.width >= im.height else (325, 510)',
  '            else:',
  '                max_w, max_h = W - 2 * margin, (H // 2) - margin - 40',
  '            scale = min(max_w / float(im.width), max_h / float(im.height))',
  '            nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))',
  '            work = im.resize((nw, nh), resample_mode)',
  '            px = (W - nw) // 2',
  '            py = y_offsets[idx] + ((max_h - nh) // 2)',
  '            hoja.paste(work, (px, py))',
  '        paginas.append(hoja)',
  '    else:',
  '        for p in img_paths:',
  '            im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")',
  '            if escaner:',
  '                im = aplicar_filtro_escaner(im)',
  '            es_horiz = (tamano == "completa" and im.width > im.height * 1.15)',
  '            W, H = (1650, 1275) if es_horiz else (1275, 1650)',
  '            hoja = Image.new("RGB", (W, H), (255, 255, 255))',
  '            avail_w, avail_h = W - 2 * margin, H - 2 * margin',
  '',
  '            if tamano == "credencial":',
  '                max_w, max_h = (510, 325) if im.width >= im.height else (325, 510)',
  '            elif tamano == "media":',
  '                max_w, max_h = avail_w, avail_h // 2',
  '            elif tamano == "cuarto":',
  '                max_w, max_h = avail_w // 2, avail_h // 2',
  '            else:',
  '                max_w, max_h = avail_w, avail_h',
  '',
  '            scale = min(max_w / float(im.width), max_h / float(im.height))',
  '            nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))',
  '            work = im.resize((nw, nh), resample_mode)',
  '',
  '            if tamano in ("media", "credencial"):',
  '                px = (W - nw) // 2',
  '                py = margin + 40 + ((max_h - nh) // 2)',
  '            elif tamano == "cuarto":',
  '                px = margin + ((max_w - nw) // 2)',
  '                py = margin + ((max_h - nh) // 2)',
  '            else:',
  '                px = margin + ((avail_w - nw) // 2)',
  '                py = margin + ((avail_h - nh) // 2)',
  '',
  '            hoja.paste(work, (px, py))',
  '            paginas.append(hoja)',
  '',
  '    if paginas:',
  '        paginas[0].save(out_pdf, "PDF", resolution=150.0, save_all=True, append_images=paginas[1:])',
  '        print("OK")',
  '',
  'if __name__ == "__main__":',
  '    main()'
].join('\n');

try { fs.writeFileSync(PY_IMG_PDF_SCRIPT, codigoPythonImgAPdf, 'utf8'); } catch (e) {}

// --- ESCRITURA ATOMICA DE ARCHIVOS JSON ---
function guardarJsonSeguro(rutaArchivo, datos) {
  try {
    const tempFile = rutaArchivo + '.tmp';
    fs.writeFileSync(tempFile, JSON.stringify(datos, null, 2), 'utf8');
    fs.renameSync(tempFile, rutaArchivo);
  } catch (e) {
    console.error('Error guardando ' + rutaArchivo + ':', e.message);
  }
}

function leerJsonSeguro(rutaArchivo, valorPorDefecto) {
  if (!fs.existsSync(rutaArchivo)) return valorPorDefecto;
  try {
    return JSON.parse(fs.readFileSync(rutaArchivo, 'utf8'));
  } catch (e) {
    return valorPorDefecto;
  }
}

let ordenes = leerJsonSeguro(DB_FILE, {});
function guardarOrdenes() { guardarJsonSeguro(DB_FILE, ordenes); }

let ventasDia = leerJsonSeguro(VENTAS_FILE, { fecha: '', pedidos: 0, hojasBN: 0, hojasColor: 0, totalCobrado: 0, historialReciente: {} });
function guardarVentas() { guardarJsonSeguro(VENTAS_FILE, ventasDia); }

let config = {
  grupoCaja: null,
  geminiApiKey: GEMINI_API_KEY_NATIVA,
  impresoraBN: IMPRESORA_BN_DEFAULT,
  impresoraColor: IMPRESORA_COLOR_DEFAULT,
  colorDisponible: true
};

if (fs.existsSync(CONFIG_FILE)) {
  config = Object.assign(config, leerJsonSeguro(CONFIG_FILE, {}));
}
if (!config.geminiApiKey || !config.geminiApiKey.startsWith('AIzaSy')) {
  config.geminiApiKey = GEMINI_API_KEY_NATIVA;
}
function guardarConfig() { guardarJsonSeguro(CONFIG_FILE, config); }
guardarConfig();

const sesiones = {};
const historialChat = {};
const colaImagenes = {};
const idsProcesados = new Set();
const mensajesPropios = new Set();
let ultimoClienteMostrador = null;
let modeloGeminiCache = null;
const INICIO_BOT = Math.floor(Date.now() / 1000);

setInterval(() => {
  try {
    const ahora = Date.now();
    const archivosEnUso = new Set(Object.values(ordenes).map(o => o.archivo));
    for (const o of Object.values(ordenes)) {
      if (o && o.rutasOriginales) o.rutasOriginales.forEach(r => archivosEnUso.add(r));
    }
    for (const s of Object.values(sesiones)) {
      if (s && s.archivo) archivosEnUso.add(s.archivo);
      if (s && s.rutasOriginales) s.rutasOriginales.forEach(r => archivosEnUso.add(r));
    }
    for (const h of Object.values(ventasDia.historialReciente || {})) {
      if (h && h.archivo) archivosEnUso.add(h.archivo);
    }
    for (const nombre of fs.readdirSync(RUTA_ARCHIVOS)) {
      const rutaCompleta = path.join(RUTA_ARCHIVOS, nombre);
      if (archivosEnUso.has(rutaCompleta)) continue;
      const stat = fs.statSync(rutaCompleta);
      if (ahora - stat.mtimeMs > 12 * 60 * 60 * 1000) fs.unlinkSync(rutaCompleta);
    }
  } catch (e) {}
}, 60 * 60 * 1000);

const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: {
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  }
});

console.log('⏳ Iniciando ' + NOMBRE_BOT + ': Abriendo Chromium y cargando sesion...');
client.on('loading_screen', (p, m) => console.log('🔄 Cargando WhatsApp:', p + '% -', m));
client.on('authenticated', () => console.log('🔐 Sesion autenticada correctamente.'));
client.on('auth_failure', m => console.log('❌ Fallo de sesion:', m));
client.on('qr', (qr) => { qrcode.generate(qr, { small: true }); });

client.on('ready', async () => {
  console.log('====================================================');
  console.log('✅ ' + NOMBRE_BOT + ' CONECTADO Y LISTO (MODO HUMANO CON GEMINI AI)');
  console.log('🖨️  Impresora B/N:', config.impresoraBN);
  console.log('🎨 Impresora Color:', config.impresoraColor);
  const testRes = await probarConexionGemini();
  console.log('🧠 Estado Gemini API:', testRes.ok ? ('Conectado (' + testRes.modelo + ')') : ('Aviso (' + testRes.error + ')'));
  console.log('====================================================');
});

async function enviar(chatId, texto) {
  try {
    const firmado = '\u200B' + texto;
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
    msg.id._serialized = msg.id.$1 || (msg.id.fromMe + '_' + rem + '_' + msg.id.id);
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
      const url = 'https://mmg.whatsapp.net' + meta.directPath;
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

  if (meta.bodyBase64 && (meta.type === 'image' || (meta.mimetype && meta.mimetype.includes('image')))) {
    const cleanB64 = meta.bodyBase64.replace(/^data:image\/\w+;base64,/, '');
    return {
      mimetype: meta.mimetype || 'image/jpeg',
      data: cleanB64,
      filename: meta.filename || 'foto.jpg'
    };
  }
  return null;
}

// ============================================================================
// CONVERSION Y ESCALADO DE IMAGENES EN HOJA CARTA + MODO ESCANER
// ============================================================================
function crearPdfDesdeJpgBuffer(jpegBuffer, widthPx, heightPx, esHorizontal) {
  const pageW = esHorizontal ? 792 : 612;
  const pageH = esHorizontal ? 612 : 792;
  const contentStr = 'q\n' + pageW + ' 0 0 ' + pageH + ' 0 0 cm\n/Im0 Do\nQ\n';
  const contentBuf = Buffer.from(contentStr, 'ascii');

  const obj1 = Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'ascii');
  const obj2 = Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'ascii');
  const obj3 = Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH + '] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n', 'ascii');
  const obj4Head = Buffer.from('4 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + widthPx + ' /Height ' + heightPx + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpegBuffer.length + ' >>\nstream\n', 'ascii');
  const obj4Foot = Buffer.from('\nendstream\nendobj\n', 'ascii');
  const obj4 = Buffer.concat([obj4Head, jpegBuffer, obj4Foot]);
  const obj5 = Buffer.concat([
    Buffer.from('5 0 obj\n<< /Length ' + contentBuf.length + ' >>\nstream\n', 'ascii'),
    contentBuf,
    Buffer.from('\nendstream\nendobj\n', 'ascii')
  ]);

  const objs = [obj1, obj2, obj3, obj4, obj5];
  const header = Buffer.from('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n', 'binary');
  const chunks = [header];
  const offsets = [];
  let currentOffset = header.length;

  for (const o of objs) {
    offsets.push(currentOffset);
    chunks.push(o);
    currentOffset += o.length;
  }

  const xrefStart = currentOffset;
  let xref = 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  for (const off of offsets) {
    xref += String(off).padStart(10, '0') + ' 00000 n \n';
  }
  xref += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF\n';
  chunks.push(Buffer.from(xref, 'ascii'));
  return Buffer.concat(chunks);
}

function convertirImagenesAPdfSimple(rutasImagenes, rutaPdfSalida, tamano = 'completa', escaner = false) {
  return new Promise((resolve) => {
    const proc = execFile('python3', [PY_IMG_PDF_SCRIPT], { timeout: 15000 }, (err, stdout) => {
      if (!err && stdout.includes('OK') && fs.existsSync(rutaPdfSalida)) {
        return resolve(true);
      }
      try {
        const jpgBuf = fs.readFileSync(rutasImagenes[0]);
        const pdfBuf = crearPdfDesdeJpgBuffer(jpgBuf, 1275, 1650, false);
        fs.writeFileSync(rutaPdfSalida, pdfBuf);
        return resolve(true);
      } catch (e) {
        return resolve(false);
      }
    });
    proc.stdin.write(JSON.stringify({
      imagenes: rutasImagenes,
      out_pdf: rutaPdfSalida,
      tamano,
      escaner: !!escaner
    }));
    proc.stdin.end();
  });
}

function detectarTamanoImagen(texto) {
  const t = (texto || '').toLowerCase().trim();
  if (/(credencial|\bine\b|\bife\b|identificaci[oó]n|licencia|tarjeta)/.test(t)) return 'credencial';
  if (/(cuarto de hoja|un cuarto|1\/4|cuarto|chica|peque[ñn]a|chiquita)/.test(t)) return 'cuarto';
  if (/(media hoja|mitad de hoja|a la mitad|media p[aá]gina|\bmedia\b|\bmitad\b|mediana|1\/2)/.test(t)) return 'media';
  if (/(hoja completa|toda la hoja|toda la p[aá]gina|\bcompleta\b|tama[ñn]o carta|carta completa|\bgrande\b|tama[ñn]o normal)/.test(t)) return 'completa';
  return null;
}

const NOMBRES_TAMANO = {
  completa: 'Hoja completa',
  media: 'Media hoja',
  cuarto: 'Un cuarto de hoja',
  credencial: 'Tamaño credencial'
};

async function redimensionarImagenSesion(sesion, nuevoTamano, activarEscaner = null) {
  if (!sesion || !sesion.esImagen || !sesion.rutasOriginales || !sesion.rutasOriginales.length) return false;
  if (typeof activarEscaner === 'boolean') sesion.modoEscaner = activarEscaner;
  const tamFinal = nuevoTamano || sesion.tamano || 'completa';

  const ok = await convertirImagenesAPdfSimple(
    sesion.rutasOriginales,
    sesion.archivo,
    tamFinal,
    !!sesion.modoEscaner
  );
  if (!ok) return false;

  const tinta = await analizarTintaPDF(sesion.archivo, sesion.rutasOriginales.length);
  sesion.tamano = tamFinal;
  sesion.paginas = tinta.paginas;
  sesion.paginasTotalesArchivo = tinta.paginas;
  sesion.detallesPorPagina = tinta.detallesPorPagina;
  sesion.costoBN = tinta.totalBNPorJuego;
  sesion.costoColor = tinta.totalColorPorJuego;
  sesion.resumenColor = tinta.resumenNiveles;
  return true;
}

// ============================================================================
// CONVERSION DE DOCUMENTOS OFFICE Y MEDIDOR DE TINTA A COLOR ($3 a $10 MXN)
// ============================================================================
function detectarTipoArchivo(mimetype, filename) {
  const mime = (mimetype || '').toLowerCase();
  const ext = path.extname(filename || '').toLowerCase();

  if (mime.includes('pdf') || ext === '.pdf') return { categoria: 'pdf', ext: '.pdf', etiqueta: 'PDF' };
  if (mime.includes('image') || ['.jpg', '.jpeg', '.png', '.webp', '.bmp'].includes(ext)) {
    return { categoria: 'imagen', ext: '.jpg', etiqueta: 'imagen' };
  }
  if (mime.includes('word') || mime.includes('officedocument.wordprocessingml') || ['.doc', '.docx', '.odt', '.rtf'].includes(ext)) {
    return { categoria: 'office', ext: ext || '.docx', etiqueta: 'documento de Word' };
  }
  if (mime.includes('presentation') || mime.includes('powerpoint') || ['.ppt', '.pptx', '.odp'].includes(ext)) {
    return { categoria: 'office', ext: ext || '.pptx', etiqueta: 'presentacion de PowerPoint' };
  }
  if (mime.includes('spreadsheet') || mime.includes('excel') || ['.xls', '.xlsx', '.ods', '.csv'].includes(ext)) {
    return { categoria: 'office', ext: ext || '.xlsx', etiqueta: 'hoja de Excel' };
  }
  if (mime.includes('text/plain') || ext === '.txt') {
    return { categoria: 'office', ext: '.txt', etiqueta: 'archivo de texto' };
  }
  return null;
}

function convertirOfficeAPdf(rutaOrigen, directorioSalida) {
  return new Promise((resolve) => {
    const cmd = 'libreoffice --headless --convert-to pdf --outdir "' + directorioSalida + '" "' + rutaOrigen + '"';
    exec(cmd, { timeout: 45000 }, (err) => {
      if (err) return resolve(null);
      const baseName = path.basename(rutaOrigen, path.extname(rutaOrigen));
      const esperado = path.join(directorioSalida, baseName + '.pdf');
      resolve(fs.existsSync(esperado) ? esperado : null);
    });
  });
}

function calcularPrecioPorCoberturaDeColor(porcentajeColor) {
  if (porcentajeColor < 0.25) return { precio: PRECIO_BN, nivel: 'B/N' };
  if (porcentajeColor <= 10.0) return { precio: PRECIO_COLOR_MIN, nivel: 'Color minimo' };
  if (porcentajeColor <= 22.0) return { precio: 4.00, nivel: 'Color ligero' };
  if (porcentajeColor <= 42.0) return { precio: PRECIO_COLOR_MED, nivel: 'Media hoja color' };
  if (porcentajeColor <= 60.0) return { precio: 6.50, nivel: 'Color medio-alto' };
  if (porcentajeColor <= 85.0) return { precio: PRECIO_COLOR_ALTO, nivel: 'Hoja completa' };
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
            detallesPorPagina: Array.from({ length: numPaginasFallback }, () => ({ precioColor: PRECIO_COLOR_MED, pctColor: 35.0, nivel: 'Media hoja color' })),
            totalColorPorJuego: numPaginasFallback * PRECIO_COLOR_MED,
            totalBNPorJuego: numPaginasFallback * PRECIO_BN,
            promedioColorPct: 35.0,
            resumenNiveles: '$' + PRECIO_COLOR_MED.toFixed(2) + ' por hoja'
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
          const dims = stdout.subarray(pos, line2End).toString('ascii').trim().split(/\s+/);
          const w = parseInt(dims[0], 10), h = parseInt(dims[1], 10);
          let line3End = stdout.indexOf(0x0A, line2End + 1);
          let pixelStart = line3End + 1;
          let pixelBytes = w * h * 3;
          if (pixelStart + pixelBytes > stdout.length) break;

          let colorPixels = 0;
          const totalPx = w * h;
          for (let p = pixelStart; p < pixelStart + pixelBytes; p += 3) {
            const r = stdout[p], g = stdout[p + 1], b = stdout[p + 2];
            if (r > 242 && g > 242 && b > 242) continue;
            const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
            if (maxC - minC > 15) colorPixels += 1.0;
          }

          const pctColor = Math.min(100, (colorPixels / totalPx) * 100);
          const infoPrecio = calcularPrecioPorCoberturaDeColor(pctColor);
          detalles.push({ pctColor: Number(pctColor.toFixed(1)), precioColor: infoPrecio.precio, nivel: infoPrecio.nivel });
          idx = pixelStart + pixelBytes;
        }

        if (!detalles.length) {
          return resolve({
            paginas: numPaginasFallback,
            detallesPorPagina: Array.from({ length: numPaginasFallback }, () => ({ precioColor: PRECIO_COLOR_MED, pctColor: 35.0, nivel: 'Media hoja color' })),
            totalColorPorJuego: numPaginasFallback * PRECIO_COLOR_MED,
            totalBNPorJuego: numPaginasFallback * PRECIO_BN,
            promedioColorPct: 35.0,
            resumenNiveles: '$' + PRECIO_COLOR_MED.toFixed(2) + ' c/u'
          });
        }

        const pags = detalles.length;
        const sumaColor = detalles.reduce((a, d) => a + d.precioColor, 0);
        const promPct = detalles.reduce((a, d) => a + d.pctColor, 0) / pags;
        const resumenNiveles = pags === 1
          ? (detalles[0].nivel + ' (' + detalles[0].pctColor + '% tinta)')
          : (promPct.toFixed(0) + '% tinta prom.');

        resolve({
          paginas: pags,
          detallesPorPagina: detalles,
          totalColorPorJuego: sumaColor,
          totalBNPorJuego: pags * PRECIO_BN,
          promedioColorPct: Number(promPct.toFixed(1)),
          resumenNiveles
        });
      }
    );
  });
}

function aplicarRangoPaginasASesion(sesion, rangoStr) {
  if (!sesion || !rangoStr) return false;
  const limpio = rangoStr.replace(/\s+/g, '');
  if (!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(limpio)) return false;

  const paginasSeleccionadas = new Set();
  for (const p of limpio.split(',')) {
    if (p.includes('-')) {
      const [ini, fin] = p.split('-').map(n => parseInt(n, 10));
      const a = Math.max(1, Math.min(ini, fin));
      const b = Math.min(sesion.paginasTotalesArchivo || sesion.paginas, Math.max(ini, fin));
      for (let i = a; i <= b; i++) paginasSeleccionadas.add(i);
    } else {
      const num = parseInt(p, 10);
      if (num >= 1 && num <= (sesion.paginasTotalesArchivo || sesion.paginas)) paginasSeleccionadas.add(num);
    }
  }
  if (paginasSeleccionadas.size === 0) return false;

  sesion.rangoPaginas = limpio;
  sesion.paginas = paginasSeleccionadas.size;
  sesion.costoBN = sesion.paginas * PRECIO_BN;

  if (sesion.detallesPorPagina && sesion.detallesPorPagina.length) {
    let sumaCol = 0;
    for (const numPag of paginasSeleccionadas) {
      const det = sesion.detallesPorPagina[numPag - 1];
      sumaCol += det ? det.precioColor : PRECIO_COLOR_MED;
    }
    sesion.costoColor = sumaCol;
  } else {
    sesion.costoColor = sesion.paginas * PRECIO_COLOR_MED;
  }
  return true;
}

// ============================================================================
// CONEXION A GEMINI AI + DETECCION DE COPIAS Y PAGINAS OPCIONALES
// ============================================================================
function obtenerFechaHoraActual() {
  const ahora = new Date();
  return {
    fecha: ahora.toLocaleDateString('es-MX', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Mazatlan' }),
    hora: ahora.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'America/Mazatlan' }),
    fechaCorta: ahora.toLocaleDateString('es-MX', { timeZone: 'America/Mazatlan' })
  };
}

function extraerJsonDeTexto(texto) {
  if (!texto) return null;
  try { return JSON.parse(texto); } catch (e) {}
  const match = texto.match(/\{[\s\S]*\}/);
  if (match) {
    try { return JSON.parse(match[0]); } catch (e2) {}
  }
  return null;
}

async function llamarEndpointGemini(apiKey, promptCompleto) {
  const clave = (apiKey || GEMINI_API_KEY_NATIVA).trim();
  const candidatos = modeloGeminiCache
    ? [modeloGeminiCache, 'gemini-3.0-flash', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash']
    : ['gemini-3.0-flash', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.0-flash'];
  const modelos = [...new Set(candidatos)];
  let primerError = '';

  for (let i = 0; i < modelos.length; i++) {
    const mod = modelos[i];
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + mod + ':generateContent?key=' + clave;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: promptCompleto }] }],
          generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
        })
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const msgErr = (errData && errData.error && errData.error.message) ? errData.error.message : ('HTTP ' + res.status);
        if (!primerError) primerError = res.status + ': ' + msgErr;
        const mSugerido = msgErr.match(/models\/(gemini-[a-z0-9.-]+)/i);
        if (mSugerido && mSugerido[1] && !modelos.includes(mSugerido[1])) modelos.splice(i + 1, 0, mSugerido[1]);
        continue;
      }

      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (rawText) {
        modeloGeminiCache = mod;
        return { ok: true, texto: rawText, modelo: mod };
      }
    } catch (e) {
      if (!primerError) primerError = e.message;
    }
  }
  return { ok: false, error: primerError || 'Error de conexion con Gemini' };
}

async function probarConexionGemini() {
  const key = (config.geminiApiKey || GEMINI_API_KEY_NATIVA).trim();
  return await llamarEndpointGemini(key, 'Responde unicamente este JSON: {"ok":true}');
}

function detectarConsultaProductoAjeno(texto) {
  const t = (texto || '').toLowerCase();
  return /\b(venden|tienen|manejan|hay|precio de|cuanto cuesta un|cuánto cuesta un)\b.*\b(mouse|raton|ratón|teclado|usb|memoria|cable|hdmi|audifonos|audífonos|cargador|funda|cartulina|pluma|lapiz|lápiz|cuaderno|libreta|folder|engargolado|enmicado|curp|acta)\b/i.test(t);
}

function detectarModoImpresion(texto, yaTieneModo = false) {
  const t = (texto || '').toLowerCase().trim();
  if (/(b[l]?anco y negro|\bbn\b|b\/n|b y n|escala de grises|negro)/.test(t)) return 'Blanco y Negro';
  if (/(\bcolor\b|a color|colores)/.test(t)) return 'Color';
  if (!yaTieneModo) {
    if (t === '1') return 'Blanco y Negro';
    if (t === '2') return 'Color';
  }
  return null;
}

// Detecta si el cliente pide voluntariamente varias copias o copias de una pagina especifica
function detectarCopiasYRangoOpcional(texto) {
  const t = (texto || '').toLowerCase().trim();
  const palabrasNum = {
    'una': 1, 'uno': 1, 'dos': 2, 'tres': 3, 'cuatro': 4, 'cinco': 5,
    'seis': 6, 'siete': 7, 'ocho': 8, 'nueve': 9, 'diez': 10
  };

  let rangoDetectado = null;
  let copiasDetectadas = null;

  const mPagPrimero = t.match(/(?:p[aá]gina|pag|hoja)\s*(\d+(?:\s*(?:a\s*la|al|-)\s*\d+)?).*?(\d+|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s*(?:copia|copias|juego|juegos|veces|tanto|tantos)/i);
  if (mPagPrimero) {
    rangoDetectado = mPagPrimero[1].replace(/\s*(?:a\s*la|al)\s*/gi, '-').replace(/\s+/g, '');
    const cRaw = mPagPrimero[2].toLowerCase();
    copiasDetectadas = palabrasNum[cRaw] || parseInt(cRaw, 10);
    return { copias: copiasDetectadas, rango: rangoDetectado };
  }

  const mCopiasPrimero = t.match(/(\d+|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s*(?:copia|copias|juego|juegos|veces|tanto|tantos).*?(?:p[aá]gina|pag|hoja)\s*(\d+(?:\s*(?:a\s*la|al|-)\s*\d+)?)/i);
  if (mCopiasPrimero) {
    const cRaw = mCopiasPrimero[1].toLowerCase();
    copiasDetectadas = palabrasNum[cRaw] || parseInt(cRaw, 10);
    rangoDetectado = mCopiasPrimero[2].replace(/\s*(?:a\s*la|al)\s*/gi, '-').replace(/\s+/g, '');
    return { copias: copiasDetectadas, rango: rangoDetectado };
  }

  const mSoloRango = t.match(/(?:solo\s+la\s+|imprime\s+la\s+|de\s+la\s+)(?:p[aá]gina|pag|hoja)s?\s*(\d+(?:\s*(?:a\s*la|al|-)\s*\d+)?)/i);
  if (mSoloRango) {
    rangoDetectado = mSoloRango[1].replace(/\s*(?:a\s*la|al)\s*/gi, '-').replace(/\s+/g, '');
  }

  const mCopiasGen = t.match(/\b(\d+|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s*(?:copia|copias|juego|juegos|tanto|tantos|veces)\b/i);
  if (mCopiasGen) {
    const cRaw = mCopiasGen[1].toLowerCase();
    copiasDetectadas = palabrasNum[cRaw] || parseInt(cRaw, 10);
  }

  return { copias: copiasDetectadas, rango: rangoDetectado };
}

function respuestaHumanaRespaldo(mensajeUsuario, sesionActiva, recienSubioArchivo) {
  const t = mensajeUsuario.toLowerCase().trim();
  const { fecha, hora } = obtenerFechaHoraActual();

  if (/(que hora|qué hora|que dia|qué día|fecha de hoy)/.test(t)) {
    return { respuesta: 'Hoy es *' + fecha + '* y son las *' + hora + '*. 😊 ¿En qué te puedo ayudar?', modo: null, copias: 1, tamano: null, listo: false };
  }

  if (/(collage|editar|edicion|edición|acomodar|esquina)/.test(t)) {
    return { respuesta: 'Por el momento no hacemos edición ni collages aquí en el chat, pero si nos mandas tu archivo listo con gusto te lo imprimimos. 😊', modo: null, copias: 1, tamano: null, listo: false };
  }

  if (sesionActiva) {
    const pags = sesionActiva.paginas;
    const copias = sesionActiva.copias || 1;
    const cBN = (sesionActiva.costoBN * copias).toFixed(2);
    const cCol = (sesionActiva.costoColor * copias).toFixed(2);

    if (sesionActiva.esImagen) {
      if (sesionActiva.tamano && sesionActiva.modo) {
        return { respuesta: '¡Perfecto!', modo: sesionActiva.modo, copias, tamano: sesionActiva.tamano, listo: true };
      }
      if (!sesionActiva.tamano && !sesionActiva.modo) {
        return {
          respuesta: '¡Listo! Recibí tu ' + sesionActiva.etiqueta + '. 😊 ¿En qué tamaño te gustaría imprimirla (*toda la hoja completa*, *media hoja*, *un cuarto* o *tamaño credencial*) y la prefieres en *blanco y negro* ($' + cBN + ') o a *color* ($' + cCol + ')?',
          modo: null, copias, tamano: null, listo: false
        };
      }
      if (sesionActiva.tamano && !sesionActiva.modo) {
        return {
          respuesta: 'Anotado en *' + NOMBRES_TAMANO[sesionActiva.tamano] + '*. 👌 ¿La imprimimos en *blanco y negro* ($' + cBN + ') o a *color* ($' + cCol + ')?',
          modo: null, copias, tamano: sesionActiva.tamano, listo: false
        };
      }
      if (!sesionActiva.tamano && sesionActiva.modo) {
        return {
          respuesta: 'Sale en *' + sesionActiva.modo + '*. 👌 ¿De qué tamaño la quieres en la hoja (*hoja completa*, *media hoja*, *un cuarto* o *tamaño credencial*)?',
          modo: sesionActiva.modo, copias, tamano: null, listo: false
        };
      }
    }

    if (sesionActiva.modo) {
      return { respuesta: '¡Perfecto!', modo: sesionActiva.modo, copias, tamano: null, listo: true };
    }

    if (recienSubioArchivo) {
      return {
        respuesta: '¡Listo! Recibí tu ' + sesionActiva.etiqueta + ' (*' + pags + ' hoja/s*).\n💰 En *B/N sale en $' + cBN + '* y a *Color en $' + cCol + '* _(' + sesionActiva.resumenColor + ')_.\n\n¿Lo quieres en *blanco y negro* o a *color*?',
        modo: null, copias, tamano: null, listo: false
      };
    }

    return {
      respuesta: '¿Tu archivo va en *blanco y negro* ($' + cBN + ') o a *color* ($' + cCol + ')? 😊',
      modo: null, copias, tamano: null, listo: false
    };
  }

  return {
    respuesta: '¡Hola! 👋 Pásame tu archivo o foto (*PDF, Word, PowerPoint, Excel o Imagen*) para cotizártelo e imprimirlo.',
    modo: null, copias: 1, tamano: null, listo: false
  };
}

async function consultarIA(chatId, mensajeUsuario, sesionActiva, recienSubioArchivo = false) {
  if (!historialChat[chatId]) historialChat[chatId] = [];
  historialChat[chatId].push({ role: 'Cliente', content: mensajeUsuario });
  if (historialChat[chatId].length > 10) historialChat[chatId].shift();

  if (sesionActiva) {
    if (sesionActiva.esImagen && /\b(escaner|esc[aá]ner|aclarar|limpiar fondo|blanquear)\b/i.test(mensajeUsuario)) {
      await redimensionarImagenSesion(sesionActiva, sesionActiva.tamano || 'completa', true);
    }

    if (sesionActiva.esImagen) {
      const tamLocal = detectarTamanoImagen(mensajeUsuario);
      if (tamLocal && tamLocal !== sesionActiva.tamano) {
        await redimensionarImagenSesion(sesionActiva, tamLocal);
      }
    }

    const opc = detectarCopiasYRangoOpcional(mensajeUsuario);
    if (opc.rango && opc.rango !== sesionActiva.rangoPaginas) {
      aplicarRangoPaginasASesion(sesionActiva, opc.rango);
    }
    if (opc.copias && opc.copias >= 1) {
      sesionActiva.copias = opc.copias;
    }

    if (!recienSubioArchivo) {
      const yaTeniaModo = !!sesionActiva.modo;
      const mLocal = detectarModoImpresion(mensajeUsuario, yaTeniaModo);
      if (mLocal) sesionActiva.modo = mLocal;
      if (/\b(doble cara|ambos lados|por los dos lados|duplex|dúplex)\b/i.test(mensajeUsuario)) {
        sesionActiva.dobleCara = true;
      } else if (/\b(una cara|un solo lado|normal)\b/i.test(mensajeUsuario)) {
        sesionActiva.dobleCara = false;
      }
    }
  }

  const { fecha, hora } = obtenerFechaHoraActual();
  const copiasActuales = sesionActiva ? (sesionActiva.copias || 1) : 1;
  const estadoTexto = sesionActiva
    ? [
        'El cliente TIENE un archivo cargado listo para cotizar/imprimir:',
        '- Tipo de archivo: ' + sesionActiva.etiqueta + ' (' + (sesionActiva.esImagen ? 'ES UNA IMAGEN/FOTO' : 'ES UN DOCUMENTO YA LISTO (PDF/Office), NO PREGUNTAR TAMANO') + ').',
        '- Paginas a imprimir: ' + sesionActiva.paginas + ' de ' + (sesionActiva.paginasTotalesArchivo || sesionActiva.paginas) + ' totales.',
        '- Rango de paginas seleccionado: ' + (sesionActiva.rangoPaginas || 'Todas') + '.',
        '- Cantidad de copias: ' + copiasActuales + ' (POR DEFECTO ES 1 COPIA. NUNCA PREGUNTES CUANTAS COPIAS OCUPA; solo cambialo si el cliente lo pide).',
        sesionActiva.esImagen ? ('- Tamano de la imagen en la hoja: ' + (sesionActiva.tamano ? NOMBRES_TAMANO[sesionActiva.tamano] : 'Pendiente (preguntar si la quiere en toda la hoja completa, media hoja, un cuarto de hoja o tamano credencial)')) : '',
        '- Precio total en Blanco y Negro: $' + (sesionActiva.costoBN * copiasActuales).toFixed(2) + ' MXN.',
        '- Precio total a Color: $' + (sesionActiva.costoColor * copiasActuales).toFixed(2) + ' MXN (' + sesionActiva.resumenColor + ').',
        '- Modo elegido hasta ahora: ' + (sesionActiva.modo || 'Pendiente (preguntar si B/N o Color)') + '.'
      ].filter(Boolean).join('\n')
    : 'El cliente aun NO ha enviado ningun archivo en esta sesion.';

  const promptCompleto = [
    'Eres el encargado humano (amable, atento, natural y directo) que atiende el WhatsApp de la papeleria "' + NOMBRE_NEGOCIO + '" en Ciudad Demo.',
    'Fecha y hora actual: ' + fecha + ', ' + hora + '.',
    'Horario de atencion: ' + HORARIO + '.',
    '',
    'REGLAS ESTRICTAS DE CONVERSACION:',
    '1. Contesta SIEMPRE como una persona real de mostrador en Mexico, muy breve (de 1 a 3 renglones maximo).',
    '2. PROHIBIDO PREGUNTAR CUANTAS COPIAS OCUPA EL CLIENTE. Siempre es 1 copia por defecto. Solo si el cliente pide 2 o mas copias (o por ejemplo "de la pagina 2 sacame 2 copias"), pones ese numero en "copias" y la pagina en "rangoPaginas".',
    '3. Si el archivo ES UN DOCUMENTO (PDF, Word, PowerPoint, Excel, TXT), NUNCA preguntes en que tamano lo quiere ni cuantas copias quiere; solo dile cuantas paginas son, cuanto sale en B/N y a Color, y preguntale si lo quiere en Blanco y Negro o a Color. En cuanto tengas el "modo", marca "listo": true.',
    '4. Si el archivo ES UNA IMAGEN/FOTO, preguntale de forma muy sencilla en que tamano la quiere en la hoja (toda la hoja completa, media hoja, un cuarto de hoja o tamano credencial) y si la quiere en Blanco y Negro o a Color. En cuanto ya tengas TANTO el "tamano" COMO el "modo", marca "listo": true de inmediato.',
    '5. NUNCA digas "asi quedaria" ni preguntes "¿asi te gusta?", porque en cuanto el cliente diga el tamano y el modo el sistema registrara el pedido directamente con su codigo PIN.',
    '',
    'ESTADO ACTUAL DEL PEDIDO:',
    estadoTexto,
    '',
    'HISTORIAL RECIENTE DE LA CONVERSACION:',
    historialChat[chatId].map(h => h.role + ': ' + h.content).join('\n'),
    '',
    'Responde UNICAMENTE con un objeto JSON valido con este formato exacto:',
    '{',
    '  "respuesta": "tu respuesta breve y natural para el cliente",',
    '  "modo": "Blanco y Negro" | "Color" | null,',
    '  "copias": numero_entero_o_1,',
    '  "tamano": "completa" | "media" | "cuarto" | "credencial" | null,',
    '  "rangoPaginas": "ej. 2 o 1-3" | null,',
    '  "dobleCara": true | false | null,',
    '  "listo": true | false',
    '}'
  ].join('\n');

  const apiKey = (config.geminiApiKey || GEMINI_API_KEY_NATIVA).trim();
  const resIA = await llamarEndpointGemini(apiKey, promptCompleto);

  if (resIA.ok) {
    const parsed = extraerJsonDeTexto(resIA.texto);
    if (parsed && parsed.respuesta) {
      if (sesionActiva) {
        if (sesionActiva.esImagen && parsed.tamano && ['completa', 'media', 'cuarto', 'credencial'].includes(parsed.tamano)) {
          if (parsed.tamano !== sesionActiva.tamano) {
            await redimensionarImagenSesion(sesionActiva, parsed.tamano);
          }
        }
        if (parsed.rangoPaginas && String(parsed.rangoPaginas) !== sesionActiva.rangoPaginas) {
          aplicarRangoPaginasASesion(sesionActiva, String(parsed.rangoPaginas));
        }
        if (typeof parsed.dobleCara === 'boolean') {
          sesionActiva.dobleCara = parsed.dobleCara;
        }
        if (parsed.modo === 'Blanco y Negro' || parsed.modo === 'Color') {
          sesionActiva.modo = parsed.modo;
        } else if (sesionActiva.modo) {
          parsed.modo = sesionActiva.modo;
        }
        if (typeof parsed.copias === 'number' && parsed.copias >= 1) {
          sesionActiva.copias = Math.floor(parsed.copias);
        } else if (!sesionActiva.copias) {
          sesionActiva.copias = 1;
        }

        if (sesionActiva.esImagen) {
          parsed.listo = !!(sesionActiva.tamano && sesionActiva.modo);
        } else {
          parsed.listo = !!sesionActiva.modo;
        }
      }
      historialChat[chatId].push({ role: 'Asistente', content: parsed.respuesta });
      return parsed;
    }
  } else {
    console.error('⚠️ Aviso al llamar a Gemini API:', resIA.error);
  }

  const localRes = respuestaHumanaRespaldo(mensajeUsuario, sesionActiva, recienSubioArchivo);
  historialChat[chatId].push({ role: 'Asistente', content: localRes.respuesta });
  return localRes;
}

// ============================================================================
// REGISTRO DE VENTAS Y GRUPO DE CAJA (BLOQUEO ESTRICTO DE IMPRESORAS + REPARACION)
// ============================================================================
function registrarVentaEnCorte(orden) {
  const { fechaCorta } = obtenerFechaHoraActual();
  if (ventasDia.fecha !== fechaCorta) {
    ventasDia = { fecha: fechaCorta, pedidos: 0, hojasBN: 0, hojasColor: 0, totalCobrado: 0, historialReciente: {} };
  }
  ventasDia.pedidos += 1;
  if (orden.modo === 'Color') {
    ventasDia.hojasColor += orden.totalHojas;
  } else {
    ventasDia.hojasBN += orden.totalHojas;
  }
  ventasDia.totalCobrado = Number((ventasDia.totalCobrado + orden.total).toFixed(2));
  if (!ventasDia.historialReciente) ventasDia.historialReciente = {};
  ventasDia.historialReciente[orden.pin] = orden;
  guardarVentas();
}

function verificarImpresoraEnCUPS(nombre) {
  return new Promise((resolve) => {
    exec('lpstat -p "' + nombre + '"', (err, stdout, stderr) => {
      const outStr = stdout ? String(stdout) : '';
      const errStr = stderr ? String(stderr) : '';
      const salida = (outStr + ' ' + errStr).trim();
      if (err || !salida) {
        return resolve({ ok: false, motivo: 'No detectada en CUPS (apagada o desconectada)' });
      }
      if (/disabled|paused|detenida|inhabilitada|unplugged|disconnected/i.test(salida)) {
        return resolve({ ok: false, motivo: 'Pausada o desconectada (' + salida.split('\n')[0] + ')' });
      }
      return resolve({ ok: true, motivo: 'Lista en CUPS' });
    });
  });
}

function autoRepararImpresoraCUPS(nombre) {
  return new Promise((resolve) => {
    exec('cupsenable "' + nombre + '" && cupsaccept "' + nombre + '"', () => {
      setTimeout(async () => {
        const est = await verificarImpresoraEnCUPS(nombre);
        resolve(est);
      }, 600);
    });
  });
}

// Bloqueo estricto: NUNCA imprime en la otra impresora si falla la que pidio el cliente
async function elegirImpresoraParaOrden(orden) {
  const esColor = (orden.modo === 'Color');
  const impresoraDestino = esColor ? config.impresoraColor : config.impresoraBN;

  if (esColor && !config.colorDisponible) {
    return {
      ok: false,
      impresora: impresoraDestino,
      mensajeError:
        '🛑 *IMPRESIÓN DETENIDA (#' + orden.pin + ')*\n' +
        'El pedido es a *Color*, pero el modo `!solobn` está activo.\n' +
        '_(No se envió a la impresora B/N para evitar que salga en otro color que el cliente no pidió)_.\n\n' +
        '🛠️ *Soluciones:*\n' +
        '• Si ya hay tinta a color: envía `!color` y vuelve a escribir *' + orden.pin + '*.\n' +
        '• Solo si el cliente acepta cambiarlo a B/N ($' + (orden.paginas * orden.copias * PRECIO_BN).toFixed(2) + ' MXN): escribe `!cambiarmodo ' + orden.pin + '`.\n' +
        '• Para cancelar: escribe `!cancelar ' + orden.pin + '`.'
    };
  }

  let check = await verificarImpresoraEnCUPS(impresoraDestino);
  if (!check.ok) {
    check = await autoRepararImpresoraCUPS(impresoraDestino);
  }

  if (!check.ok) {
    return {
      ok: false,
      impresora: impresoraDestino,
      mensajeError:
        '⚠️ *NO SE PUDO IMPRIMIR EL PEDIDO #' + orden.pin + ' (' + orden.modo + ')*\n' +
        '_(El pedido se retuvo y NO se mandó a la otra impresora para respetar el color que pidió el cliente)_.\n\n' +
        '🔍 *Qué pasó en ' + impresoraDestino + ':* ' + check.motivo + '\n\n' +
        '🛠️ *Soluciones:*\n' +
        '1️⃣ Revisa que *' + impresoraDestino + '* esté encendida y bien conectada por USB.\n' +
        '2️⃣ Escribe `!reparar` aquí en el grupo y vuelve a enviar *' + orden.pin + '*.\n' +
        '3️⃣ Solo si el cliente autoriza cambiarlo a ' + (esColor ? 'Blanco y Negro' : 'Color') + ': escribe `!cambiarmodo ' + orden.pin + '`.'
    };
  }

  return { ok: true, impresora: impresoraDestino, mensajeError: null };
}

function construirComandoLP(impresora, orden, forzarGris) {
  const opciones = ['-d "' + impresora + '"', '-n ' + (orden.copias || 1), '-o fit-to-page'];
  if (forzarGris) opciones.push('-o ColorModel=Gray');
  if (orden.dobleCara) opciones.push('-o sides=two-sided-long-edge');
  if (orden.rangoPaginas) opciones.push('-o page-ranges=' + orden.rangoPaginas);
  return 'lp ' + opciones.join(' ') + ' "' + orden.archivo + '"';
}

const TEXTO_COMANDOS_CAJA =
  '📋 *COMANDOS Y ATAJOS DEL GRUPO DE IMPRESIONES (' + NOMBRE_BOT + ')*\n\n' +
  '🖨️ *PEDIDOS E IMPRESIÓN:*\n' +
  '• *PIN (ej. `4812`)* ➔ Libera e imprime el pedido únicamente en su impresora asignada.\n' +
  '• `pendientes` o `lista` ➔ Muestra todos los pedidos en cola esperando pago.\n' +
  '• `!detalle PIN` ➔ Muestra el desglose hoja por hoja de tinta y precio del pedido.\n' +
  '• `!aclarar PIN` ➔ Aplica el Modo Escáner Nítido al PDF de una foto oscura antes de imprimir.\n' +
  '• `!reimprimir PIN` ➔ Reimprime un pedido de los últimos 20 min sin cobrarlo doble.\n' +
  '• `!cambiarmodo PIN` ➔ Cambia un pedido entre Color y B/N recalculando el precio (solo si el cliente lo pide).\n' +
  '• `!cancelar PIN` ➔ Borra un pedido pendiente y elimina su archivo.\n\n' +
  '🛠️ *IMPRESORAS Y SOLUCIÓN DE FALLOS:*\n' +
  '• `!reparar` ➔ Destraba colas en CUPS y reactiva automáticamente ambas impresoras.\n' +
  '• `!estado` o `!testia` ➔ Muestra el estado de las impresoras en CUPS, cola y conexión con Gemini AI.\n' +
  '• `!solobn` ➔ Pausa impresiones a color.\n' +
  '• `!color` ➔ Reactiva impresiones a color.\n' +
  '• `!impresoracolor Nombre` ➔ Cambia el nombre de la impresora a color en CUPS.\n\n' +
  '💰 *CAJA Y MOSTRADOR:*\n' +
  '• `!corte` o `!ventas` ➔ Muestra las ventas del día y conteo de hojas B/N y Color.\n' +
  '• `!reiniciarcorte` ➔ Reinicia el contador del día a $0.00 MXN.\n' +
  '• `!r Tu respuesta` ➔ Responde desde aquí al último cliente que hizo una duda de mostrador.\n' +
  '• `!caja` ➔ Vincula este grupo como Caja.\n' +
  '• `!ayuda` o `!comandos` ➔ Muestra todos estos comandos.';

async function manejarGrupoCaja(msg, texto) {
  const t = texto.trim();
  const tLow = t.toLowerCase();

  if (tLow === '!caja' || tLow === 'caja') {
    config.grupoCaja = msg.from;
    guardarConfig();
    await enviar(msg.from, '✅ *Grupo de Caja vinculado con ' + NOMBRE_BOT + '.*\n\n' + TEXTO_COMANDOS_CAJA);
    return;
  }

  if (tLow === '!ayuda' || tLow === '!comandos' || tLow === 'ayuda' || tLow === 'comandos') {
    await enviar(msg.from, TEXTO_COMANDOS_CAJA);
    return;
  }

  if (tLow === '!reparar') {
    const cmdRep = 'cancel -a && cupsenable "' + config.impresoraBN + '" && cupsaccept "' + config.impresoraBN + '" && cupsenable "' + config.impresoraColor + '" && cupsaccept "' + config.impresoraColor + '"';
    exec(cmdRep, async () => {
      const okBN = await verificarImpresoraEnCUPS(config.impresoraBN);
      const okCol = await verificarImpresoraEnCUPS(config.impresoraColor);
      await enviar(
        msg.from,
        '🔧 *Auto-reparación de CUPS ejecutada:*\n' +
        '• *B/N (' + config.impresoraBN + '):* ' + (okBN.ok ? '🟢 Lista' : ('🔴 ' + okBN.motivo)) + '\n' +
        '• *Color (' + config.impresoraColor + '):* ' + (okCol.ok ? '🟢 Lista' : ('🔴 ' + okCol.motivo))
      );
    });
    return;
  }

  if (tLow.startsWith('!detalle ')) {
    const pinDet = tLow.replace('!detalle ', '').trim();
    const ordDet = ordenes[pinDet] || (ventasDia.historialReciente && ventasDia.historialReciente[pinDet]);
    if (!ordDet || !fs.existsSync(ordDet.archivo)) {
      return await enviar(msg.from, '❌ No se encontró el archivo del pedido *#' + pinDet + '*.');
    }
    const tinta = await analizarTintaPDF(ordDet.archivo, ordDet.paginas);
    let msgDet = '🔎 *DESGLOSE POR PÁGINA DEL PEDIDO #' + pinDet + '*\n';
    tinta.detallesPorPagina.forEach((d, i) => {
      msgDet += '• *Pág ' + (i + 1) + ':* ' + d.pctColor + '% tinta (' + d.nivel + ') ➔ Color: $' + d.precioColor.toFixed(2) + ' | B/N: $2.00\n';
    });
    msgDet += '\n💰 *Total registrado (' + ordDet.modo + ' × ' + ordDet.copias + ' copia/s):* *$' + ordDet.total.toFixed(2) + ' MXN*';
    await enviar(msg.from, msgDet);
    return;
  }

  if (tLow.startsWith('!aclarar ')) {
    const pinAcl = tLow.replace('!aclarar ', '').trim();
    const ordAcl = ordenes[pinAcl];
    if (!ordAcl || !ordAcl.rutasOriginales || !ordAcl.rutasOriginales.length) {
      return await enviar(msg.from, '❌ El pedido *#' + pinAcl + '* no es una imagen activa.');
    }
    const ok = await convertirImagenesAPdfSimple(ordAcl.rutasOriginales, ordAcl.archivo, ordAcl.tamano || 'completa', true);
    if (!ok) return await enviar(msg.from, '⚠️ No se pudo aplicar el filtro escáner a *#' + pinAcl + '*.');
    const tinta = await analizarTintaPDF(ordAcl.archivo, ordAcl.paginas);
    ordAcl.total = Number(((ordAcl.modo === 'Blanco y Negro' ? tinta.totalBNPorJuego : tinta.totalColorPorJuego) * ordAcl.copias).toFixed(2));
    ordAcl.detalleTinta = ordAcl.modo === 'Color' ? tinta.resumenNiveles : ('$' + PRECIO_BN.toFixed(2) + ' c/u');
    guardarOrdenes();
    await enviar(msg.from, '✨ *Modo Escáner aplicado al PDF del pedido #' + pinAcl + '* (sombras eliminadas).\n💰 *Nuevo total a cobrar:* *$' + ordAcl.total.toFixed(2) + ' MXN*\nEnvía *' + pinAcl + '* para imprimir.');
    return;
  }

  if (tLow.startsWith('!cambiarmodo ')) {
    const pinMod = tLow.replace('!cambiarmodo ', '').trim();
    if (!ordenes[pinMod]) return await enviar(msg.from, '❌ No existe el pedido pendiente *#' + pinMod + '*.');
    const ord = ordenes[pinMod];
    if (ord.modo === 'Color') {
      ord.modo = 'Blanco y Negro';
      ord.total = Number((ord.paginas * ord.copias * PRECIO_BN).toFixed(2));
      ord.detalleTinta = '$' + PRECIO_BN.toFixed(2) + ' c/u';
    } else {
      const tinta = await analizarTintaPDF(ord.archivo, ord.paginas);
      ord.modo = 'Color';
      ord.total = Number((tinta.totalColorPorJuego * ord.copias).toFixed(2));
      ord.detalleTinta = tinta.resumenNiveles;
    }
    guardarOrdenes();
    await enviar(msg.from, '🔄 Pedido *#' + pinMod + '* cambiado a *' + ord.modo + '*.\n💰 *Nuevo total a cobrar: $' + ord.total.toFixed(2) + ' MXN*.\nEscribe *' + pinMod + '* para imprimirlo.');
    return;
  }

  if (tLow.startsWith('!r ')) {
    const resp = t.substring(3).trim();
    if (!ultimoClienteMostrador) return await enviar(msg.from, '⚠️ No hay ninguna consulta reciente de mostrador para responder.');
    await enviar(ultimoClienteMostrador, '💬 *Respuesta de mostrador:* ' + resp);
    await enviar(msg.from, '✅ Respuesta enviada al cliente.');
    return;
  }

  if (tLow === '!testia' || tLow === '!estado') {
    const r = await probarConexionGemini();
    const okBN = await verificarImpresoraEnCUPS(config.impresoraBN);
    const okCol = await verificarImpresoraEnCUPS(config.impresoraColor);
    const numPend = Object.keys(ordenes).length;

    await enviar(
      msg.from,
      '📊 *ESTADO DEL SISTEMA (' + NOMBRE_BOT + ')*\n' +
      '• *Gemini AI:* ' + (r.ok ? ('✅ Conectado (' + r.modelo + ')') : ('⚠️ Error (' + r.error + ')')) + '\n' +
      '• *Impresora B/N (' + config.impresoraBN + '):* ' + (okBN.ok ? '🟢 Lista en CUPS' : ('🔴 ' + okBN.motivo)) + '\n' +
      '• *Impresora Color (' + config.impresoraColor + '):* ' + (okCol.ok ? '🟢 Lista en CUPS' : ('🔴 ' + okCol.motivo)) + '\n' +
      '• *Pedidos pendientes en cola:* ' + numPend
    );
    return;
  }

  if (tLow === '!corte' || tLow === '!ventas' || tLow === 'corte') {
    const { fechaCorta } = obtenerFechaHoraActual();
    if (ventasDia.fecha !== fechaCorta) {
      ventasDia = { fecha: fechaCorta, pedidos: 0, hojasBN: 0, hojasColor: 0, totalCobrado: 0, historialReciente: {} };
      guardarVentas();
    }
    await enviar(
      msg.from,
      '💰 *CORTE DE CAJA DEL DÍA (' + ventasDia.fecha + ')*\n' +
      '• *Pedidos impresos:* ' + ventasDia.pedidos + '\n' +
      '• *Hojas B/N:* ' + ventasDia.hojasBN + '\n' +
      '• *Hojas Color:* ' + ventasDia.hojasColor + '\n' +
      '• *Total cobrado hoy:* *$' + ventasDia.totalCobrado.toFixed(2) + ' MXN*'
    );
    return;
  }

  if (tLow === '!reiniciarcorte') {
    const { fechaCorta } = obtenerFechaHoraActual();
    ventasDia = { fecha: fechaCorta, pedidos: 0, hojasBN: 0, hojasColor: 0, totalCobrado: 0, historialReciente: {} };
    guardarVentas();
    await enviar(msg.from, '🔄 Contador de ventas del día reiniciado a *$0.00 MXN*.');
    return;
  }

  if (tLow.startsWith('!cancelar ')) {
    const pinBorrar = tLow.replace('!cancelar ', '').trim();
    if (!ordenes[pinBorrar]) return await enviar(msg.from, '❌ No hay ningún pedido pendiente con el código *#' + pinBorrar + '*.');
    const ordB = ordenes[pinBorrar];
    delete ordenes[pinBorrar];
    guardarOrdenes();
    try { if (fs.existsSync(ordB.archivo)) fs.unlinkSync(ordB.archivo); } catch (e) {}
    for (const rImg of (ordB.rutasOriginales || [])) {
      try { if (fs.existsSync(rImg)) fs.unlinkSync(rImg); } catch (e) {}
    }
    await enviar(msg.from, '🗑️ Pedido *#' + pinBorrar + '* eliminado de la cola.');
    return;
  }

  if (tLow.startsWith('!reimprimir ')) {
    const pinRe = tLow.replace('!reimprimir ', '').trim();
    const ordRe = (ventasDia.historialReciente && ventasDia.historialReciente[pinRe]) || ordenes[pinRe];
    if (!ordRe || !fs.existsSync(ordRe.archivo)) {
      return await enviar(msg.from, '❌ El archivo del pedido *#' + pinRe + '* ya no está disponible en caché para reimprimir.');
    }
    const sel = await elegirImpresoraParaOrden(ordRe);
    if (!sel.ok) return await enviar(msg.from, sel.mensajeError);
    const forzarGris = (ordRe.modo === 'Blanco y Negro');
    const cmd = construirComandoLP(sel.impresora, ordRe, forzarGris);
    await enviar(msg.from, '🔁 *Reimprimiendo pedido #' + pinRe + '* en *' + sel.impresora + '*...');
    exec(cmd);
    return;
  }

  if (tLow === '!solobn') {
    config.colorDisponible = false; guardarConfig();
    await enviar(msg.from, '⚪ Modo *Solo Blanco y Negro* activado.');
    return;
  }

  if (tLow === '!color') {
    config.colorDisponible = true; guardarConfig();
    await enviar(msg.from, '🎨 Modo *Color* activado ($3 a $10 MXN según cobertura).');
    return;
  }

  if (tLow.startsWith('!impresoracolor ')) {
    config.impresoraColor = t.substring('!impresoracolor '.length).trim();
    guardarConfig();
    await enviar(msg.from, '🖨️🎨 Impresora Color configurada: *' + config.impresoraColor + '*');
    return;
  }

  if (tLow === 'pendientes' || tLow === 'lista') {
    const codigos = Object.keys(ordenes);
    if (!codigos.length) return await enviar(msg.from, '📭 No hay pedidos pendientes por imprimir.');
    let r = '📋 *PEDIDOS PENDIENTES (' + codigos.length + '):*\n';
    for (const pin of codigos) {
      const o = ordenes[pin];
      const extras = [o.tamano ? NOMBRES_TAMANO[o.tamano] : null, o.rangoPaginas ? ('págs ' + o.rangoPaginas) : null, o.dobleCara ? 'doble cara' : null].filter(Boolean).join(', ');
      r += '• *#' + pin + '*: ' + o.paginas + ' pág × ' + o.copias + ' (' + o.modo + (extras ? (' | ' + extras) : '') + ') ➔ *$' + o.total.toFixed(2) + '*\n';
    }
    await enviar(msg.from, r);
    return;
  }

  if (/^\d{4}$/.test(tLow)) {
    const pin = tLow;
    if (!config.grupoCaja) { config.grupoCaja = msg.from; guardarConfig(); }
    if (!ordenes[pin]) return await enviar(msg.from, '❌ El código *' + pin + '* no existe o ya fue impreso.');

    const orden = ordenes[pin];
    const sel = await elegirImpresoraParaOrden(orden);

    if (!sel.ok) {
      await enviar(msg.from, sel.mensajeError);
      return;
    }

    const forzarGris = (orden.modo === 'Blanco y Negro');
    const cmd = construirComandoLP(sel.impresora, orden, forzarGris);
    const tamStr = orden.tamano ? (' | ' + NOMBRES_TAMANO[orden.tamano]) : '';

    await enviar(
      msg.from,
      '🖨️ *Imprimiendo pedido #' + pin + ' en ' + sel.impresora + '...*\n' +
      '• *Archivo:* ' + orden.etiqueta + ' (' + orden.paginas + ' pág × ' + orden.copias + ' copia/s)\n' +
      '• *Modo:* ' + orden.modo + ' _(' + orden.detalleTinta + ')_' + tamStr + (orden.dobleCara ? ' | Doble cara' : '') + (orden.rangoPaginas ? (' | Págs: ' + orden.rangoPaginas) : '') + '\n' +
      '• *Total cobrado:* *$' + orden.total.toFixed(2) + ' MXN*'
    );

    exec(cmd, async (err) => {
      if (err) {
        return await enviar(
          msg.from,
          '⚠️ *Error de comunicación con ' + sel.impresora + ' en el pedido #' + pin + '.*\n' +
          'El pedido sigue guardado y NO se envió a otra impresora.\n' +
          '👉 Verifica que esté encendida, escribe `!reparar` y vuelve a enviar *' + pin + '*.'
        );
      }
      if (orden.cliente) {
        try { await enviar(orden.cliente, '🖨️ *¡Tu pedido #' + pin + ' ya se está imprimiendo!* Pasa al mostrador por tus hojas. ¡Muchas gracias por tu compra! 😊'); } catch (e) {}
      }
      registrarVentaEnCorte(orden);
      const rutaTemp = orden.archivo;
      const imgsTemp = orden.rutasOriginales || [];
      delete ordenes[pin];
      guardarOrdenes();
      setTimeout(() => {
        try {
          if (fs.existsSync(rutaTemp)) fs.unlinkSync(rutaTemp);
          for (const rImg of imgsTemp) {
            if (fs.existsSync(rImg)) fs.unlinkSync(rImg);
          }
          if (ventasDia.historialReciente && ventasDia.historialReciente[pin]) {
            delete ventasDia.historialReciente[pin];
            guardarVentas();
          }
        } catch (e) {}
      }, 20 * 60 * 1000);
    });
  }
}

// ============================================================================
// PROCESAMIENTO DE IMAGENES (PREGUNTA TAMANO Y ESCALA EL PDF AUTOMATICAMENTE)
// ============================================================================
async function procesarLoteImagenesSimple(chatId) {
  try {
    const lote = colaImagenes[chatId];
    if (!lote || !lote.mensajes.length) return;
    const listaMsgs = lote.mensajes.slice();
    const textoAcumulado = (lote.texto || '').trim();
    delete colaImagenes[chatId];

    const rutasDescargadas = [];
    for (let i = 0; i < listaMsgs.length; i++) {
      const m = listaMsgs[i];
      const media = await descargarArchivoSeguro(m);
      if (media && media.data) {
        const rutaImg = path.join(RUTA_ARCHIVOS, 'img_' + Date.now() + '_' + i + '.jpg');
        fs.writeFileSync(rutaImg, Buffer.from(media.data, 'base64'));
        rutasDescargadas.push(rutaImg);
      }
    }

    if (rutasDescargadas.length === 0) {
      await enviar(chatId, '⚠️ No pude descargar tu imagen. ¿Me la podrías reenviar por favor?');
      return;
    }

    if (sesiones[chatId]) {
      try { if (sesiones[chatId].archivo && fs.existsSync(sesiones[chatId].archivo)) fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {}
      for (const rOld of (sesiones[chatId].rutasOriginales || [])) {
        try { if (fs.existsSync(rOld)) fs.unlinkSync(rOld); } catch (e) {}
      }
    }

    const idTemp = Date.now().toString().slice(-6);
    const rutaPdfFinal = path.join(RUTA_ARCHIVOS, 'temp_' + idTemp + '.pdf');

    const tamanoInicial = detectarTamanoImagen(textoAcumulado);
    const modoEscanerInicial = /\b(escaner|esc[aá]ner|aclarar|limpiar fondo|blanquear)\b/i.test(textoAcumulado);
    const okPdf = await convertirImagenesAPdfSimple(
      rutasDescargadas,
      rutaPdfFinal,
      tamanoInicial || 'completa',
      modoEscanerInicial
    );

    if (!okPdf || !fs.existsSync(rutaPdfFinal)) {
      await enviar(chatId, '⚠️ Hubo un problema procesando tu imagen. ¿Podrías enviármela de nuevo?');
      return;
    }

    const numFotos = rutasDescargadas.length;
    const tinta = await analizarTintaPDF(rutaPdfFinal, numFotos);
    const opc = detectarCopiasYRangoOpcional(textoAcumulado);

    sesiones[chatId] = {
      esImagen: true,
      rutasOriginales: rutasDescargadas,
      archivo: rutaPdfFinal,
      tamano: tamanoInicial,
      modoEscaner: modoEscanerInicial,
      paginas: tinta.paginas,
      paginasTotalesArchivo: tinta.paginas,
      detallesPorPagina: tinta.detallesPorPagina,
      etiqueta: numFotos > 1 ? (numFotos + ' imágenes') : 'imagen',
      costoBN: tinta.totalBNPorJuego,
      costoColor: tinta.totalColorPorJuego,
      resumenColor: tinta.resumenNiveles,
      rangoPaginas: null,
      dobleCara: false,
      modo: detectarModoImpresion(textoAcumulado, false),
      copias: opc.copias || 1
    };

    if (sesiones[chatId].tamano && sesiones[chatId].modo) {
      await finalizarOrden(chatId, sesiones[chatId]);
      return;
    }

    const resIA = await consultarIA(
      chatId,
      textoAcumulado || ('Acabo de enviar ' + (numFotos > 1 ? (numFotos + ' imágenes') : 'una imagen') + ' para imprimir'),
      sesiones[chatId],
      true
    );

    if (resIA.listo && sesiones[chatId].tamano && sesiones[chatId].modo) {
      await finalizarOrden(chatId, sesiones[chatId]);
      return;
    }

    await enviar(chatId, resIA.respuesta);
  } catch (err) {
    console.error('Error en procesarLoteImagenesSimple:', err.message);
    try { await enviar(chatId, '⚠️ Ocurrió un detalle al leer tu imagen. Intenta reenviarla por favor.'); } catch (e) {}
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
    if (texto.startsWith('\u200B') || mensajesPropios.has(texto)) return;

    if (texto.toLowerCase().startsWith('!apikey ')) {
      const nuevaKey = texto.substring(8).trim();
      config.geminiApiKey = nuevaKey;
      modeloGeminiCache = null;
      guardarConfig();
      const prueba = await probarConexionGemini();
      if (prueba.ok) {
        await enviar(msg.from, '✅ *¡API Key de Gemini actualizada y conectada!* (Modelo: *' + prueba.modelo + '*).');
      } else {
        await enviar(msg.from, '⚠️ Google reportó un error con esa clave: `' + prueba.error + '`.');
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
        try { if (sesiones[chatId].archivo && fs.existsSync(sesiones[chatId].archivo)) fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {}
        for (const rOld of (sesiones[chatId].rutasOriginales || [])) {
          try { if (fs.existsSync(rOld)) fs.unlinkSync(rOld); } catch (e) {}
        }
      }
      delete sesiones[chatId];
      delete colaImagenes[chatId];
      delete historialChat[chatId];
      await enviar(chatId, '🔄 Pedido cancelado y sesión limpia. Cuando gustes puedes enviarme otro archivo. 😊');
      return;
    }

    // 1. SI EL CLIENTE ENVIA UN DOCUMENTO O IMAGEN
    if (msg.hasMedia) {
      const rawMime = (msg._data && msg._data.mimetype) || msg.mimetype || '';
      const rawFile = (msg._data && msg._data.filename) || msg.filename || '';
      const esImagenDirecta = msg.type === 'image' || rawMime.includes('image') || /\.(jpg|jpeg|png|webp)$/i.test(rawFile);

      if (esImagenDirecta) {
        if (!colaImagenes[chatId]) {
          colaImagenes[chatId] = { mensajes: [], texto: '', timer: null };
        }
        colaImagenes[chatId].mensajes.push(msg);
        if (texto) colaImagenes[chatId].texto += ' ' + texto;

        if (colaImagenes[chatId].timer) clearTimeout(colaImagenes[chatId].timer);
        colaImagenes[chatId].timer = setTimeout(() => procesarLoteImagenesSimple(chatId), 1800);
        return;
      }

      const media = await descargarArchivoSeguro(msg);
      if (!media || !media.data) {
        await enviar(chatId, '⚠️ No pude descargar tu archivo, ¿me lo podrías reenviar por favor?');
        return;
      }

      const infoTipo = detectarTipoArchivo(media.mimetype, media.filename);
      if (!infoTipo) {
        await enviar(chatId, '⚠️ Por favor envíame tu archivo en formato *PDF, Word, PowerPoint, Excel o Imagen (JPG/PNG)*.');
        return;
      }

      if (infoTipo.categoria === 'imagen') {
        if (!colaImagenes[chatId]) colaImagenes[chatId] = { mensajes: [], texto: '', timer: null };
        colaImagenes[chatId].mensajes.push(msg);
        if (texto) colaImagenes[chatId].texto += ' ' + texto;
        if (colaImagenes[chatId].timer) clearTimeout(colaImagenes[chatId].timer);
        colaImagenes[chatId].timer = setTimeout(() => procesarLoteImagenesSimple(chatId), 1200);
        return;
      }

      // DOCUMENTOS (PDF / WORD / EXCEL / POWERPOINT / TXT) -> SE SALTA TAMANO Y SE ASUME 1 COPIA
      const idTemp = Date.now().toString().slice(-6);
      const rutaOrig = path.join(RUTA_ARCHIVOS, 'orig_' + idTemp + infoTipo.ext);
      fs.writeFileSync(rutaOrig, Buffer.from(media.data, 'base64'));

      let rutaPdfFinal = rutaOrig;
      if (infoTipo.categoria === 'office') {
        await enviar(chatId, '⏳ _Recibiendo tu ' + infoTipo.etiqueta + ' y calculando páginas..._');
        const conv = await convertirOfficeAPdf(rutaOrig, RUTA_ARCHIVOS);
        try { fs.unlinkSync(rutaOrig); } catch (e) {}
        if (!conv) {
          await enviar(chatId, '⚠️ No pude convertir ese ' + infoTipo.etiqueta + '. ¿Podrías guardarlo como PDF y enviármelo por favor?');
          return;
        }
        rutaPdfFinal = path.join(RUTA_ARCHIVOS, 'temp_' + idTemp + '.pdf');
        fs.renameSync(conv, rutaPdfFinal);
      }

      let pagsFallback = 1;
      try {
        const dPdf = await pdf(fs.readFileSync(rutaPdfFinal));
        pagsFallback = (dPdf && dPdf.numpages) ? dPdf.numpages : 1;
      } catch (e) {}

      const tinta = await analizarTintaPDF(rutaPdfFinal, pagsFallback);

      if (sesiones[chatId]) {
        try { if (sesiones[chatId].archivo && fs.existsSync(sesiones[chatId].archivo)) fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {}
        for (const rOld of (sesiones[chatId].rutasOriginales || [])) {
          try { if (fs.existsSync(rOld)) fs.unlinkSync(rOld); } catch (e) {}
        }
      }

      const opcDoc = detectarCopiasYRangoOpcional(texto);
      sesiones[chatId] = {
        esImagen: false,
        archivo: rutaPdfFinal,
        paginas: tinta.paginas,
        paginasTotalesArchivo: tinta.paginas,
        detallesPorPagina: tinta.detallesPorPagina,
        etiqueta: infoTipo.etiqueta,
        costoBN: tinta.totalBNPorJuego,
        costoColor: tinta.totalColorPorJuego,
        resumenColor: tinta.resumenNiveles,
        rangoPaginas: null,
        dobleCara: false,
        modo: detectarModoImpresion(texto, false),
        copias: opcDoc.copias || 1
      };
      if (opcDoc.rango) aplicarRangoPaginasASesion(sesiones[chatId], opcDoc.rango);

      if (sesiones[chatId].modo) {
        await finalizarOrden(chatId, sesiones[chatId]);
        return;
      }

      const resIA = await consultarIA(chatId, texto || ('Acabo de enviar un ' + infoTipo.etiqueta), sesiones[chatId], true);

      if (resIA.listo && sesiones[chatId].modo) {
        await finalizarOrden(chatId, sesiones[chatId]);
        return;
      }

      await enviar(chatId, resIA.respuesta);
      return;
    }

    // 2. SI EL CLIENTE ENVIA TEXTO
    if (texto.length > 0) {
      if (colaImagenes[chatId]) {
        colaImagenes[chatId].texto += ' ' + texto;
        return;
      }

      if (!sesiones[chatId] && detectarConsultaProductoAjeno(texto)) {
        ultimoClienteMostrador = chatId;
        await enviar(chatId, 'Este número es exclusivo para recibir archivos de impresión automática 😊, pero ya le pasé tu pregunta al encargado en mostrador para que te confirme enseguida.');
        if (config.grupoCaja) {
          const numLimpio = chatId.replace('@c.us', '');
          await enviar(
            config.grupoCaja,
            '🙋‍♂️ *CONSULTA EN MOSTRADOR*\n' +
            '• *Cliente:* +' + numLimpio + '\n' +
            '• *Preguntó:* "' + texto + '"\n\n' +
            '👉 Para responderle desde aquí escribe:\n`!r Tu respuesta aquí`'
          );
        }
        return;
      }

      const sesion = sesiones[chatId] || null;
      const resIA = await consultarIA(chatId, texto, sesion, false);

      if (sesion && sesion.archivo && fs.existsSync(sesion.archivo)) {
        if (resIA.listo && sesion.modo && (!sesion.esImagen || sesion.tamano)) {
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
    await enviar(chatId, '⚠️ Primero envíame el archivo o imagen que deseas imprimir por favor.');
    return;
  }

  const modo = sesion.modo || 'Blanco y Negro';
  const copias = sesion.copias || 1;
  const costoPorJuego = modo === 'Blanco y Negro' ? sesion.costoBN : sesion.costoColor;
  const totalHojas = sesion.paginas * copias;
  const totalPrecio = Number((costoPorJuego * copias).toFixed(2));

  let pin;
  do {
    pin = Math.floor(1000 + Math.random() * 9000).toString();
  } while (ordenes[pin]);

  const rutaFinal = path.join(RUTA_ARCHIVOS, pin + '_impresion.pdf');
  fs.renameSync(sesion.archivo, rutaFinal);

  ordenes[pin] = {
    pin,
    cliente: chatId,
    archivo: rutaFinal,
    rutasOriginales: sesion.rutasOriginales || null,
    etiqueta: sesion.etiqueta,
    tamano: sesion.esImagen ? (sesion.tamano || 'completa') : null,
    paginas: sesion.paginas,
    rangoPaginas: sesion.rangoPaginas || null,
    dobleCara: !!sesion.dobleCara,
    copias,
    totalHojas,
    modo,
    detalleTinta: modo === 'Color' ? sesion.resumenColor : ('$' + PRECIO_BN.toFixed(2) + ' c/u'),
    total: totalPrecio,
    fecha: new Date().toLocaleString('es-MX', { timeZone: 'America/Mazatlan' })
  };
  guardarOrdenes();
  delete sesiones[chatId];
  delete historialChat[chatId];

  const infoExtra = [
    sesion.esImagen && sesion.tamano ? NOMBRES_TAMANO[sesion.tamano] : null,
    sesion.modoEscaner ? 'Modo Escáner' : null,
    sesion.rangoPaginas ? ('Págs: ' + sesion.rangoPaginas) : null,
    sesion.dobleCara ? 'Doble cara' : null
  ].filter(Boolean).join(' | ');

  const msgCliente =
    '✅ *¡Listo! Tu pedido quedó registrado*\n' +
    '• *Archivo:* ' + sesion.etiqueta + ' (' + sesion.paginas + ' pág × ' + copias + ' copia/s = *' + totalHojas + ' hoja/s*)\n' +
    '• *Modo:* ' + modo + (infoExtra ? (' _(' + infoExtra + ')_') : '') + '\n' +
    '💰 *Total a pagar:* *$' + totalPrecio.toFixed(2) + ' MXN*\n\n' +
    '🔢 *TU CÓDIGO DE IMPRESIÓN:* *' + pin + '*\n' +
    '_(Menciónalo en caja al pagar para liberar tus impresiones)_';

  await enviar(chatId, msgCliente);

  if (config.grupoCaja) {
    try {
      await enviar(
        config.grupoCaja,
        '🔔 *NUEVO PEDIDO EN CAJA #' + pin + '*\n\n' +
        '📄 *Trabajo:* ' + sesion.etiqueta + ' (' + sesion.paginas + ' pág × ' + copias + ' copia/s = *' + totalHojas + ' hoja/s*)\n' +
        '🎨 *Modo:* ' + modo + (infoExtra ? (' (' + infoExtra + ')') : '') + '\n' +
        '💰 *COBRAR: $' + totalPrecio.toFixed(2) + ' MXN*\n\n' +
        '🖨️ _Envía *' + pin + '* en este grupo para liberar la impresión._'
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
