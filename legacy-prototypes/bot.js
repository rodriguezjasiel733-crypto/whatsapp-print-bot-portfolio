// ============================================================================
// BOT2 - ASISTENTE HUMANO CON GEMINI AI (RECORTE AUTOMATICO DE INE SIN FONDO)
// - Recorte Automatico de Credencial (Gemini Vision Box + Pulidor de Bordes PIL):
//   * Elimina la mesa/fondo alrededor de la INE y deja unicamente la credencial.
//   * Endereza automaticamente la credencial a horizontal (8.6 x 5.4 cm reales).
//   * Coloca el FRENTE en la esquina superior izquierda y el REVERSO en la esquina
//     superior derecha en la misma cara de la hoja (identico a la plantilla de Word).
// - Precios solo al final junto con el PIN (sin precios adelantados que confundan).
// - Union Multiformato + Duplex Selectivo por Pagina + Cancelacion 100% Real.
// ============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec, execFile } = require('child_process');

process.on('uncaughtException', (err) => console.error('⚠️ [ blindaje ] Excepcion:', err.message));
process.on('unhandledRejection', (reason) => console.error('⚠️ [ blindaje ] Promesa:', reason));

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
      let mod = false;
      if (!uContent.includes('msg.id.$1')) {
        uContent = uContent.replace(
          'const msg = message.serialize();',
          'const msg = message ? message.serialize() : {}; if (msg && msg.id && !msg.id._serialized && msg.id.$1) { msg.id._serialized = msg.id.$1; }'
        );
        mod = true;
      }
      if (uContent.includes('window.Store.MediaTypes.msgToMediaType({') && !uContent.includes('id: "temp_id"')) {
        uContent = uContent.replace(
          'window.Store.MediaTypes.msgToMediaType({',
          'window.Store.MediaTypes.msgToMediaType({ id: "temp_id",'
        );
        mod = true;
      }
      if (mod) fs.writeFileSync(utilsPath, uContent, 'utf8');
    }
  } catch (e) {}
}
aplicarParcheWWebJS();

const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const pdf = require('pdf-page-counter');

// ================= CONFIGURACION DEL NEGOCIO (BOT2) =================
const NOMBRE_BOT = 'Bot2';
const NOMBRE_NEGOCIO = 'Jr Software / Papeleria y Ciber';
const HORARIO = 'Lunes a Domingo de 8:00 AM a 9:00 PM';
const GEMINI_API_KEY_NATIVA = process.env.GEMINI_API_KEY || '';

const IMPRESORA_BN_DEFAULT = 'M337x-387x-407x-Series'; // Samsung Laser M4072FD (B/N + Duplex)
const IMPRESORA_COLOR_DEFAULT = 'Epson_Color';          // Epson EcoTank L3250 (Color)

const PRECIO_BN = 2.00;
const PRECIO_COLOR_MIN = 3.00;
const PRECIO_COLOR_MED = 5.00;
const PRECIO_COLOR_ALTO = 8.00;
const PRECIO_COLOR_MAX = 10.00;
const PRECIO_ESCANEO_NORMAL = 5.00;
const PRECIO_ESCANEO_MAYOREO = 4.00;
// ====================================================================

const RUTA_ARCHIVOS = path.join(__dirname, 'archivos');
const DB_FILE = path.join(__dirname, 'ordenes.json');
const VENTAS_FILE = path.join(__dirname, 'ventas.json');
const CONFIG_FILE = path.join(__dirname, 'config.json');
const PY_IMG_PDF_SCRIPT = path.join(__dirname, 'img_to_pdf.py');
const BLANK_PDF_FILE = path.join(RUTA_ARCHIVOS, 'blank_spacer.pdf');

if (!fs.existsSync(RUTA_ARCHIVOS)) fs.mkdirSync(RUTA_ARCHIVOS, { recursive: true });

function calcularCostoEscaneo(numHojas) {
  const n = Math.max(1, parseInt(numHojas, 10) || 1);
  const precioUnitario = n >= 21 ? PRECIO_ESCANEO_MAYOREO : PRECIO_ESCANEO_NORMAL;
  return { hojas: n, precioUnitario, total: Number((n * precioUnitario).toFixed(2)) };
}

// Script en Python con Recorte Automatico de Credencial (Coordenadas Gemini + Pulidor PIL sin fondo)
const codigoPythonImgAPdf = [
  'import sys, os, json, io, base64',
  'from PIL import Image, ImageOps, ImageEnhance',
  '',
  'def aplicar_filtro_escaner(im):',
  '    gris = im.convert("L")',
  '    gris = ImageOps.autocontrast(gris, cutoff=2)',
  '    tabla = [255 if i > 195 else int((i / 195.0) * 210) for i in range(256)]',
  '    limpia = gris.point(tabla)',
  '    return ImageEnhance.Contrast(limpia.convert("RGB")).enhance(1.35)',
  '',
  'def detectar_y_recortar_fondo_pil(im, tenia_caja_ia=False):',
  '    W_orig, H_orig = im.size',
  '    if W_orig < 80 or H_orig < 80:',
  '        return im',
  '    escala = 240.0 / max(W_orig, H_orig)',
  '    w, h = max(40, int(W_orig * escala)), max(40, int(H_orig * escala))',
  '    bilinear = getattr(Image, "Resampling", Image).BILINEAR',
  '    small = im.resize((w, h), bilinear).convert("RGB")',
  '    px = small.load()',
  '',
  '    muestras_borde = []',
  '    for x in range(w):',
  '        muestras_borde.append(px[x, 0])',
  '        muestras_borde.append(px[x, h - 1])',
  '    for y in range(h):',
  '        muestras_borde.append(px[0, y])',
  '        muestras_borde.append(px[w - 1, y])',
  '',
  '    bg_r = sum(p[0] for p in muestras_borde) / len(muestras_borde)',
  '    bg_g = sum(p[1] for p in muestras_borde) / len(muestras_borde)',
  '    bg_b = sum(p[2] for p in muestras_borde) / len(muestras_borde)',
  '',
  '    c_r, c_g, c_b, cnt = 0, 0, 0, 0',
  '    for y in range(int(h * 0.3), int(h * 0.7)):',
  '        for x in range(int(w * 0.3), int(w * 0.7)):',
  '            p = px[x, y]',
  '            c_r += p[0]; c_g += p[1]; c_b += p[2]; cnt += 1',
  '    c_r /= max(1, cnt); c_g /= max(1, cnt); c_b /= max(1, cnt)',
  '',
  '    dist_bg_centro = ((bg_r - c_r)**2 + (bg_g - c_g)**2 + (bg_b - c_b)**2) ** 0.5',
  '    if tenia_caja_ia and dist_bg_centro < 26:',
  '        return im',
  '',
  '    def pixel_parece_credencial(p):',
  '        d_bg = ((p[0] - bg_r)**2 + (p[1] - bg_g)**2 + (p[2] - bg_b)**2) ** 0.5',
  '        brillo = (p[0] + p[1] + p[2]) / 3.0',
  '        brillo_bg = (bg_r + bg_g + bg_b) / 3.0',
  '        return d_bg > max(25.0, dist_bg_centro * 0.40) or abs(brillo - brillo_bg) > 26.0',
  '',
  '    max_trim = 0.18 if tenia_caja_ia else 0.44',
  '    top, bottom, left, right = 0, h - 1, 0, w - 1',
  '',
  '    while top < int(h * max_trim):',
  '        frac = sum(1 for x in range(int(w * 0.15), int(w * 0.85)) if pixel_parece_credencial(px[x, top])) / max(1, int(w * 0.7))',
  '        if frac > 0.36:',
  '            break',
  '        top += 1',
  '',
  '    while bottom > int(h * (1.0 - max_trim)) and bottom > top + 20:',
  '        frac = sum(1 for x in range(int(w * 0.15), int(w * 0.85)) if pixel_parece_credencial(px[x, bottom])) / max(1, int(w * 0.7))',
  '        if frac > 0.36:',
  '            break',
  '        bottom -= 1',
  '',
  '    while left < int(w * max_trim):',
  '        frac = sum(1 for y in range(top, bottom + 1) if pixel_parece_credencial(px[left, y])) / max(1, bottom - top + 1)',
  '        if frac > 0.36:',
  '            break',
  '        left += 1',
  '',
  '    while right > int(w * (1.0 - max_trim)) and right > left + 20:',
  '        frac = sum(1 for y in range(top, bottom + 1) if pixel_parece_credencial(px[right, y])) / max(1, bottom - top + 1)',
  '        if frac > 0.36:',
  '            break',
  '        right -= 1',
  '',
  '    x1 = int((left / float(w)) * W_orig)',
  '    y1 = int((top / float(h)) * H_orig)',
  '    x2 = int(((right + 1) / float(w)) * W_orig)',
  '    y2 = int(((bottom + 1) / float(h)) * H_orig)',
  '',
  '    if x2 - x1 > W_orig * 0.22 and y2 - y1 > H_orig * 0.22:',
  '        pad_x = int((x2 - x1) * 0.012)',
  '        pad_y = int((y2 - y1) * 0.012)',
  '        return im.crop((x1 + pad_x, y1 + pad_y, x2 - pad_x, y2 - pad_y))',
  '    return im',
  '',
  'def preparar_credencial(im, resample_mode, info_recorte=None):',
  '    tenia_caja = False',
  '    borde_sup = ""',
  '    if isinstance(info_recorte, dict):',
  '        borde_sup = str(info_recorte.get("bordeSuperior") or "").lower().strip()',
  '        caja = info_recorte.get("caja")',
  '        if isinstance(caja, list) and len(caja) == 4:',
  '            try:',
  '                ymin, xmin, ymax, xmax = [float(v) for v in caja]',
  '                if max(ymin, xmin, ymax, xmax) <= 1.0:',
  '                    ymin, xmin, ymax, xmax = ymin * 1000.0, xmin * 1000.0, ymax * 1000.0, xmax * 1000.0',
  '                y1, y2 = min(ymin, ymax), max(ymin, ymax)',
  '                x1, x2 = min(xmin, xmax), max(xmin, xmax)',
  '                bw, bh = x2 - x1, y2 - y1',
  '                if bw > 80 and bh > 80 and (bw < 985 or bh < 985):',
  '                    x1 += bw * 0.015',
  '                    x2 -= bw * 0.015',
  '                    y1 += bh * 0.015',
  '                    y2 -= bh * 0.015',
  '                    W, H = im.size',
  '                    left = max(0, int((x1 / 1000.0) * W))',
  '                    top = max(0, int((y1 / 1000.0) * H))',
  '                    right = min(W, int((x2 / 1000.0) * W))',
  '                    bottom = min(H, int((y2 / 1000.0) * H))',
  '                    if right - left > 50 and bottom - top > 50:',
  '                        im = im.crop((left, top, right, bottom))',
  '                        tenia_caja = True',
  '            except Exception:',
  '                pass',
  '',
  '    im = detectar_y_recortar_fondo_pil(im, tenia_caja_ia=tenia_caja)',
  '',
  '    if borde_sup == "derecha":',
  '        im = im.rotate(90, expand=True)',
  '    elif borde_sup == "izquierda":',
  '        im = im.rotate(270, expand=True)',
  '    elif borde_sup == "abajo":',
  '        im = im.rotate(180, expand=True)',
  '    elif im.height > im.width * 1.04:',
  '        im = im.rotate(90, expand=True)',
  '',
  '    if im.height > im.width * 1.04:',
  '        im = im.rotate(90, expand=True)',
  '',
  '    return im.resize((508, 319), resample_mode)',
  '',
  'def main():',
  '    data = json.loads(sys.stdin.read())',
  '    resample_mode = getattr(Image, "Resampling", Image).LANCZOS',
  '    if data.get("crear_blanca"):',
  '        hoja = Image.new("RGB", (1275, 1650), (255, 255, 255))',
  '        hoja.save(data["out_pdf"], "PDF", resolution=150.0)',
  '        print("OK")',
  '        return',
  '    if data.get("miniatura_vision"):',
  '        thumbs = []',
  '        for p in data.get("imagenes", []):',
  '            im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")',
  '            im.thumbnail((640, 640), resample_mode)',
  '            buf = io.BytesIO()',
  '            im.save(buf, format="JPEG", quality=75)',
  '            thumbs.append(base64.b64encode(buf.getvalue()).decode("ascii"))',
  '        print(json.dumps({"ok": True, "thumbs": thumbs}))',
  '        return',
  '    img_paths = data["imagenes"]',
  '    out_pdf = data["out_pdf"]',
  '    tamano = data.get("tamano", "completa")',
  '    escaner = data.get("escaner", False)',
  '    duplex = data.get("duplex", False)',
  '    duplicar_unica = data.get("duplicar_unica", False)',
  '    recortes = data.get("recortes") or {}',
  '    paginas = []',
  '    margin = 65',
  '',
  '    if tamano == "credencial":',
  '        W, H = 1275, 1650',
  '        pad_x_izq, pad_x_der, pad_y_top = 105, 662, 140',
  '        for i in range(0, len(img_paths), 2):',
  '            par = img_paths[i:i+2]',
  '            hoja = Image.new("RGB", (W, H), (255, 255, 255))',
  '            for idx, p in enumerate(par):',
  '                im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")',
  '                info_rec = recortes.get(os.path.basename(p))',
  '                work = preparar_credencial(im, resample_mode, info_rec)',
  '                if escaner: work = aplicar_filtro_escaner(work)',
  '                px = pad_x_izq if idx == 0 else pad_x_der',
  '                hoja.paste(work, (px, pad_y_top))',
  '            paginas.append(hoja)',
  '    elif len(img_paths) == 2 and tamano == "media" and not duplex:',
  '        W, H = 1275, 1650',
  '        hoja = Image.new("RGB", (W, H), (255, 255, 255))',
  '        y_offsets = [margin + 40, (H // 2) + 20]',
  '        for idx, p in enumerate(img_paths):',
  '            im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")',
  '            if escaner: im = aplicar_filtro_escaner(im)',
  '            max_w, max_h = W - 2 * margin, (H // 2) - margin - 40',
  '            scale = min(max_w / float(im.width), max_h / float(im.height))',
  '            nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))',
  '            work = im.resize((nw, nh), resample_mode)',
  '            hoja.paste(work, ((W - nw) // 2, y_offsets[idx] + ((max_h - nh) // 2)))',
  '        paginas.append(hoja)',
  '    else:',
  '        for p in img_paths:',
  '            im = ImageOps.exif_transpose(Image.open(p)).convert("RGB")',
  '            if escaner: im = aplicar_filtro_escaner(im)',
  '            es_horiz = (tamano == "completa" and im.width > im.height * 1.15)',
  '            W, H = (1650, 1275) if es_horiz else (1275, 1650)',
  '            hoja = Image.new("RGB", (W, H), (255, 255, 255))',
  '            avail_w, avail_h = W - 2 * margin, H - 2 * margin',
  '            if tamano == "media": max_w, max_h = avail_w, avail_h // 2',
  '            elif tamano == "cuarto": max_w, max_h = avail_w // 2, avail_h // 2',
  '            else: max_w, max_h = avail_w, avail_h',
  '            scale = min(max_w / float(im.width), max_h / float(im.height))',
  '            nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))',
  '            work = im.resize((nw, nh), resample_mode)',
  '            if tamano == "media": px, py = (W - nw) // 2, margin + 40 + ((max_h - nh) // 2)',
  '            elif tamano == "cuarto": px, py = margin + ((max_w - nw) // 2), margin + ((max_h - nh) // 2)',
  '            else: px, py = margin + ((avail_w - nw) // 2), margin + ((avail_h - nh) // 2)',
  '            hoja.paste(work, (px, py))',
  '            paginas.append(hoja)',
  '        if duplex and len(paginas) == 1 and duplicar_unica:',
  '            paginas.append(paginas[0].copy())',
  '',
  '    if paginas:',
  '        paginas[0].save(out_pdf, "PDF", resolution=150.0, save_all=True, append_images=paginas[1:])',
  '        print("OK")',
  '',
  'if __name__ == "__main__":',
  '    main()'
].join('\n');

try { fs.writeFileSync(PY_IMG_PDF_SCRIPT, codigoPythonImgAPdf, 'utf8'); } catch (e) {}

function guardarJsonSeguro(rutaArchivo, datos) {
  try {
    const tempFile = rutaArchivo + '.tmp';
    fs.writeFileSync(tempFile, JSON.stringify(datos, null, 2), 'utf8');
    fs.renameSync(tempFile, rutaArchivo);
  } catch (e) {}
}

function leerJsonSeguro(rutaArchivo, valorPorDefecto) {
  if (!fs.existsSync(rutaArchivo)) return valorPorDefecto;
  try { return JSON.parse(fs.readFileSync(rutaArchivo, 'utf8')); } catch (e) { return valorPorDefecto; }
}

let ordenes = leerJsonSeguro(DB_FILE, {});
function guardarOrdenes() { guardarJsonSeguro(DB_FILE, ordenes); }

let ventasDia = leerJsonSeguro(VENTAS_FILE, { fecha: '', pedidos: 0, hojasBN: 0, hojasColor: 0, hojasEscaneadas: 0, totalCobrado: 0, historialReciente: {} });
function guardarVentas() { guardarJsonSeguro(VENTAS_FILE, ventasDia); }

let config = {
  grupoCaja: null,
  geminiApiKey: GEMINI_API_KEY_NATIVA,
  impresoraBN: IMPRESORA_BN_DEFAULT,
  impresoraColor: IMPRESORA_COLOR_DEFAULT,
  colorDisponible: true
};

if (fs.existsSync(CONFIG_FILE)) config = Object.assign(config, leerJsonSeguro(CONFIG_FILE, {}));
if (!config.geminiApiKey || !config.geminiApiKey.startsWith('AIzaSy')) config.geminiApiKey = GEMINI_API_KEY_NATIVA;
function guardarConfig() { guardarJsonSeguro(CONFIG_FILE, config); }
guardarConfig();

const sesiones = {};
const historialChat = {};
const historialCaja = [];
const colaUniversal = {};
const promesasColaChat = {};
const turnoActualChat = {};
const idsProcesados = new Set();
const mensajesPropios = new Set();
const modelosObsoletos = new Set(['gemini-1.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-3.0-flash']);
let ultimoClienteMostrador = null;
let ultimoClienteEscaneo = null;
let modeloGeminiCache = 'gemini-flash-latest';
const INICIO_BOT = Math.floor(Date.now() / 1000);

const NOTA_AVISO_EDICION = '💡 _Nota: Con gusto aplicamos el ajuste automático, aunque recuerda que para que quede exacto a tu gusto siempre recomendamos enviar la imagen ya editada (no nos hacemos responsables si varía un poquito el resultado)._ 😊';

function avanzarTurnoChat(chatId) {
  turnoActualChat[chatId] = (turnoActualChat[chatId] || 0) + 1;
  return turnoActualChat[chatId];
}

function obtenerTurnoChat(chatId) {
  return turnoActualChat[chatId] || 0;
}

function ejecutarEnColaDeChat(chatId, tareaAsync) {
  const previa = promesasColaChat[chatId] || Promise.resolve();
  const siguiente = previa
    .then(() => tareaAsync())
    .catch((err) => console.error('Error en cola de ' + chatId + ':', err.message));
  promesasColaChat[chatId] = siguiente;
  return siguiente;
}

function recolectarArchivosDeObjeto(obj, setDestino) {
  if (!obj) return;
  if (obj.archivo) setDestino.add(obj.archivo);
  if (obj.archivoOriginalUnaCara) setDestino.add(obj.archivoOriginalUnaCara);
  if (obj.rutasOriginales) obj.rutasOriginales.forEach(r => setDestino.add(r));
  if (obj.bloques) {
    obj.bloques.forEach(b => {
      if (b.rutaPdf) setDestino.add(b.rutaPdf);
      if (b.rutasOriginales) b.rutasOriginales.forEach(r => setDestino.add(r));
    });
  }
}

async function cancelarTodoDelCliente(chatId, enviarConfirmacion = true) {
  avanzarTurnoChat(chatId);
  const pinesCancelados = [];

  if (colaUniversal[chatId]) {
    if (colaUniversal[chatId].timer) clearTimeout(colaUniversal[chatId].timer);
    delete colaUniversal[chatId];
  }

  if (sesiones[chatId]) {
    const setSes = new Set();
    recolectarArchivosDeObjeto(sesiones[chatId], setSes);
    setSes.forEach(f => { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {} });
    delete sesiones[chatId];
  }

  for (const pin of Object.keys(ordenes)) {
    if (ordenes[pin] && ordenes[pin].cliente === chatId) {
      const ordB = ordenes[pin];
      pinesCancelados.push(pin);
      delete ordenes[pin];
      const setOrd = new Set();
      recolectarArchivosDeObjeto(ordB, setOrd);
      setOrd.forEach(f => { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {} });
    }
  }

  if (pinesCancelados.length > 0) guardarOrdenes();
  delete historialChat[chatId];

  if (pinesCancelados.length > 0 && config.grupoCaja) {
    await enviar(
      config.grupoCaja,
      '🗑️ *PEDIDO CANCELADO POR EL CLIENTE*\n' +
      '• *Código(s) eliminado(s):* #' + pinesCancelados.join(', #') + '\n' +
      '_(Ya fue borrado de la cola y no se cobrará ni imprimirá)_'
    );
  }

  if (enviarConfirmacion) {
    const txtPines = pinesCancelados.length > 0 ? (' (código *#' + pinesCancelados.join(', #') + '* eliminado)') : '';
    await enviar(
      chatId,
      '🗑️ *¡Listo! Tu pedido ha sido cancelado por completo*' + txtPines + '.\n' +
      'Tu sesión quedó limpia desde cero; cuando gustes puedes enviarme tu nuevo archivo. 😊'
    );
  }
  return pinesCancelados;
}

function detectarIntencionCancelar(texto) {
  const t = (texto || '').toLowerCase().trim();
  if (!t) return false;
  if (/^(c[aáe]?s?n[csz]el[aáo0]?r?|cnacel[aáo]?r?|reiniciar|limpiar|borrar|borralo|b[oó]rralo|eliminar)$/i.test(t)) return true;
  if (/\b(cancela|cancelar|cancelalo|canc[eé]lalo|csncela|cansela|cancelar todo|borra el pedido|borrar todo|elimina el pedido|empezar de cero|pedido de cero|desde cero|no te ped[ií] eso|olv[ií]dalo)\b/i.test(t)) {
    return true;
  }
  return false;
}

function detectarIntencionDeshacerUnion(texto) {
  const t = (texto || '').toLowerCase().trim();
  return /\b(no los juntes|no lo juntes|no las juntes|separados|por separado|quita el [uú]ltimo|quitar el [uú]ltimo|deshacer)\b/i.test(t);
}

setInterval(() => {
  try {
    const ahora = Date.now();
    const archivosEnUso = new Set([BLANK_PDF_FILE]);
    for (const o of Object.values(ordenes)) recolectarArchivosDeObjeto(o, archivosEnUso);
    for (const s of Object.values(sesiones)) recolectarArchivosDeObjeto(s, archivosEnUso);
    for (const h of Object.values(ventasDia.historialReciente || {})) recolectarArchivosDeObjeto(h, archivosEnUso);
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
    protocolTimeout: 120000,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  }
});

console.log('⏳ Iniciando ' + NOMBRE_BOT + ': Abriendo Chromium y cargando sesion...');
client.on('loading_screen', (p, m) => console.log('🔄 Cargando WhatsApp:', p + '% -', m));
client.on('authenticated', () => console.log('🔐 Sesion autenticada correctamente.'));
client.on('auth_failure', m => console.log('❌ Fallo de sesion:', m));
client.on('qr', (qr) => qrcode.generate(qr, { small: true }));

client.on('ready', async () => {
  console.log('====================================================');
  console.log('✅ ' + NOMBRE_BOT + ' CONECTADO Y LISTO (RECORTE INE SIN FONDO + PRECIO AL FINAL)');
  console.log('🖨️  Impresora B/N:', config.impresoraBN);
  console.log('🎨 Impresora Color:', config.impresoraColor);
  const testRes = await probarConexionGemini();
  console.log('🧠 Estado Gemini API:', testRes.ok ? ('Conectado (' + testRes.modelo + ')') : ('Aviso (' + testRes.error + ')'));
  console.log('====================================================');
});

async function mostrarEscribiendo(chatId) {
  try {
    const chat = await client.getChatById(chatId);
    if (chat && chat.sendStateTyping) await chat.sendStateTyping();
  } catch (e) {}
}

async function enviar(chatId, texto) {
  try {
    const firmado = '\u200B' + texto;
    mensajesPropios.add(firmado.trim());
    setTimeout(() => mensajesPropios.delete(firmado.trim()), 20000);
    const res = await client.sendMessage(chatId, firmado, { sendSeen: false });
    if (res && res.id && res.id.id) idsProcesados.add(res.id.id);
    return res;
  } catch (err) {
    console.error('Error al enviar mensaje:', err.message);
    return null;
  }
}

async function enviarArchivoSeguro(chatId, rutaArchivo, mimeType, nombreVisible, captionTexto) {
  const b64 = fs.readFileSync(rutaArchivo).toString('base64');
  const media = new MessageMedia(mimeType, b64, nombreVisible);
  const firmado = captionTexto ? ('\u200B' + captionTexto) : '';
  if (firmado) {
    mensajesPropios.add(firmado.trim());
    setTimeout(() => mensajesPropios.delete(firmado.trim()), 25000);
  }
  const res = await client.sendMessage(chatId, media, {
    caption: firmado || undefined,
    sendMediaAsDocument: mimeType === 'application/pdf',
    sendSeen: false
  });
  if (res && res.id && res.id.id) idsProcesados.add(res.id.id);
  return res;
}

// ============================================================================
// DETECCION VISUAL Y RECORTE EXACTO DE CREDENCIAL INE (SIN FONDO DE MESA)
// ============================================================================
function generarMiniaturasBase64(rutasImagenes) {
  return new Promise((resolve) => {
    const proc = execFile('python3', [PY_IMG_PDF_SCRIPT], { timeout: 8000 }, (err, stdout) => {
      if (!err && stdout) {
        try {
          const parsed = JSON.parse(stdout.trim());
          if (parsed && Array.isArray(parsed.thumbs) && parsed.thumbs.length > 0) {
            return resolve(parsed.thumbs);
          }
        } catch (e) {}
      }
      const fallback = [];
      for (const r of rutasImagenes) {
        try {
          if (fs.existsSync(r)) fallback.push(fs.readFileSync(r).toString('base64'));
        } catch (e) {}
      }
      resolve(fallback);
    });
    proc.stdin.write(JSON.stringify({ miniatura_vision: true, imagenes: rutasImagenes }));
    proc.stdin.end();
  });
}

async function analizarImagenesIneConGemini(rutasImagenes, textoUsuario = '') {
  const mencionoIneExplicito = /\b(ine|ife)\b/i.test(textoUsuario || '');
  if (!rutasImagenes || rutasImagenes.length === 0 || rutasImagenes.length > 2) {
    return { esINE: mencionoIneExplicito, lados: [], mapaRecortes: {} };
  }

  const thumbsB64 = await generarMiniaturasBase64(rutasImagenes);
  if (!thumbsB64.length) {
    return { esINE: mencionoIneExplicito, lados: [], mapaRecortes: {} };
  }

  const clave = (config.geminiApiKey || GEMINI_API_KEY_NATIVA).trim();
  const baseModels = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3.0-flash'];
  const candidatos = modeloGeminiCache ? [modeloGeminiCache, ...baseModels] : baseModels;
  const modelos = [...new Set(candidatos)];

  const parts = [
    {
      text: [
        'Observa la(s) imagen(es) adjunta(s) y responde UNICAMENTE un objeto JSON.',
        '1. Pon "esINE": true SI Y SOLO SI al menos una imagen es una Credencial para Votar mexicana del INE o IFE:',
        '   - FRENTE: dice "INSTITUTO NACIONAL ELECTORAL", "CREDENCIAL PARA VOTAR", "MEXICO", trae foto del ciudadano, domicilio y CURP.',
        '   - REVERSO: trae dos codigos QR cuadrados grandes juntos, codigo de barras arriba, logo INE y abajo 3 renglones de caracteres "IDMEX...<<<...".',
        '2. Si es otro tipo de credencial distinta (escolar, licencia, gafete, etc.) o cualquier otra foto, pon "esINE": false.',
        '3. En el arreglo "detalles", incluye un objeto por cada imagen en el mismo orden:',
        '   - "lado": "frente" | "reverso" | "otro"',
        '   - "caja": [ymin, xmin, ymax, xmax] en escala de 0 a 1000 marcando EXACTAMENTE los 4 bordes del plastico de la credencial (recortando y dejando totalmente fuera la mesa, cama o fondo alrededor).',
        '   - "bordeSuperior": "arriba" | "abajo" | "izquierda" | "derecha" indicando hacia que lado de la foto apunta el borde superior de la credencial (donde dice "INSTITUTO NACIONAL ELECTORAL" en el frente, o donde esta el codigo de barras negro y el logo INE en el reverso).',
        'Responde solo este JSON:',
        '{"esINE": true, "detalles": [{"lado": "frente", "caja": [210, 180, 820, 790], "bordeSuperior": "derecha"}]}'
      ].join('\n')
    }
  ];

  for (const b64 of thumbsB64) {
    parts.push({ inlineData: { mimeType: 'image/jpeg', data: b64 } });
  }

  for (const mod of modelos) {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + mod + ':generateContent?key=' + clave;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8500);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: { temperature: 0.1 }
        })
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      const parsed = extraerJsonDeTexto(rawText);
      if (parsed && typeof parsed.esINE === 'boolean') {
        modeloGeminiCache = mod;
        const detalles = Array.isArray(parsed.detalles) ? parsed.detalles : [];
        const lados = [];
        const mapaRecortes = {};

        for (let i = 0; i < rutasImagenes.length; i++) {
          const baseName = path.basename(rutasImagenes[i]);
          const det = detalles[i] || {};
          const lado = det.lado || (Array.isArray(parsed.lados) ? parsed.lados[i] : 'otro') || 'otro';
          lados.push(lado);
          mapaRecortes[baseName] = {
            lado,
            caja: Array.isArray(det.caja) && det.caja.length === 4 ? det.caja : null,
            bordeSuperior: det.bordeSuperior || 'arriba'
          };
        }

        console.log('🪪 [Vision INE + Recorte] Resultado:', JSON.stringify({ esINE: parsed.esINE, mapaRecortes }));
        return {
          esINE: parsed.esINE || mencionoIneExplicito,
          lados,
          mapaRecortes
        };
      }
    } catch (e) {
      clearTimeout(timer);
    }
  }

  return { esINE: mencionoIneExplicito, lados: [], mapaRecortes: {} };
}

function ordenarFrenteYReversoIne(rutasImagenes, mapaRecortes) {
  if (!Array.isArray(rutasImagenes) || rutasImagenes.length !== 2 || !mapaRecortes) {
    return rutasImagenes;
  }
  const r0 = mapaRecortes[path.basename(rutasImagenes[0])];
  const r1 = mapaRecortes[path.basename(rutasImagenes[1])];
  if (r0 && r1 && r0.lado === 'reverso' && r1.lado === 'frente') {
    return [rutasImagenes[1], rutasImagenes[0]];
  }
  return rutasImagenes;
}

// ============================================================================
// MOTOR PDF: UNION DE DISTINTOS FORMATOS + DUPLEX SELECTIVO POR PAGINA
// ============================================================================
function unirArchivosPDF(listaRutasPdf, rutaSalida) {
  return new Promise((resolve) => {
    const args = ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=pdfwrite', '-sOutputFile=' + rutaSalida].concat(listaRutasPdf);
    execFile('gs', args, { timeout: 35000 }, (err) => {
      resolve(!err && fs.existsSync(rutaSalida) && fs.statSync(rutaSalida).size > 100);
    });
  });
}

function asegurarHojaBlancaPDF() {
  return new Promise((resolve) => {
    if (fs.existsSync(BLANK_PDF_FILE) && fs.statSync(BLANK_PDF_FILE).size > 100) return resolve(BLANK_PDF_FILE);
    const proc = execFile('python3', [PY_IMG_PDF_SCRIPT], { timeout: 10000 }, () => {
      resolve(fs.existsSync(BLANK_PDF_FILE) ? BLANK_PDF_FILE : null);
    });
    proc.stdin.write(JSON.stringify({ crear_blanca: true, out_pdf: BLANK_PDF_FILE }));
    proc.stdin.end();
  });
}

function dividirPdfEnPaginasIndividuales(rutaPdf, prefijoId) {
  return new Promise((resolve) => {
    const patron = path.join('/tmp', 'split_' + prefijoId + '_%d.pdf');
    execFile('gs', ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=pdfwrite', '-sOutputFile=' + patron, rutaPdf], { timeout: 30000 }, (err) => {
      if (err) return resolve([]);
      const lista = [];
      let idx = 1;
      while (idx <= 500) {
        const p = path.join('/tmp', 'split_' + prefijoId + '_' + idx + '.pdf');
        if (fs.existsSync(p)) { lista.push(p); idx++; } else break;
      }
      resolve(lista);
    });
  });
}

async function ensamblarPdfCompuesto(obj) {
  if (!obj) return false;

  if (obj.bloques && obj.bloques.length) {
    for (let i = 0; i < obj.bloques.length; i++) {
      const b = obj.bloques[i];
      if (b.tipo === 'imagen' && b.rutasOriginales && b.rutasOriginales.length) {
        const tamImg = b.tamano || obj.tamano || 'completa';
        const esCred = (tamImg === 'credencial');
        const dupUnica = !!(obj.bloques.length === 1 && obj.dobleCara && !esCred && b.rutasOriginales.length === 1 && obj.modoDuplexUnaPagina === 'duplicar');
        const recortesMapa = Object.assign({}, obj.recortesIne || {}, b.recortesIne || {});
        await convertirImagenesAPdfSimple(
          b.rutasOriginales,
          b.rutaPdf,
          tamImg,
          !!(b.modoEscaner || obj.modoEscaner),
          esCred ? false : !!obj.dobleCara,
          dupUnica,
          recortesMapa
        );
      }
    }
  }

  if (!obj.bloques || obj.bloques.length <= 1) {
    if (obj.bloques && obj.bloques.length === 1 && obj.bloques[0].rutaPdf && obj.bloques[0].rutaPdf !== obj.archivo) {
      try { fs.copyFileSync(obj.bloques[0].rutaPdf, obj.archivo); } catch (e) {}
    }
    await asegurarDosCarasEnObjeto(obj);
    const tinta1 = await analizarTintaPDF(obj.archivo, obj.paginas || 1);
    obj.paginas = tinta1.paginas;
    obj.paginasTotalesArchivo = tinta1.paginas;
    obj.detallesPorPagina = tinta1.detallesPorPagina;
    obj.costoBN = tinta1.totalBNPorJuego;
    obj.costoColor = tinta1.totalColorPorJuego;
    obj.resumenColor = tinta1.resumenNiveles;
    obj.esTotalmenteBN = tinta1.esTotalmenteBN;
    return true;
  }

  const rutasReales = obj.bloques.map(b => b.rutaPdf).filter(r => r && fs.existsSync(r));
  if (rutasReales.length === 0) return false;

  const rutaSoloReales = obj.archivo + '_reales_temp.pdf';
  const okReales = await unirArchivosPDF(rutasReales, rutaSoloReales);
  if (!okReales) return false;

  const tintaReales = await analizarTintaPDF(rutaSoloReales, rutasReales.length);
  obj.paginas = tintaReales.paginas;
  obj.paginasTotalesArchivo = tintaReales.paginas;
  obj.detallesPorPagina = tintaReales.detallesPorPagina;
  obj.costoBN = tintaReales.totalBNPorJuego;
  obj.costoColor = tintaReales.totalColorPorJuego;
  obj.resumenColor = tintaReales.resumenNiveles;
  obj.esTotalmenteBN = tintaReales.esTotalmenteBN;

  if (obj.duplexSelectivo && obj.duplexSelectivo.paginaObjetivo >= 1) {
    obj.dobleCara = true;
    const pagObj = obj.duplexSelectivo.paginaObjetivo;
    const restoNormal = (obj.duplexSelectivo.restoNormal !== false);

    let idxBase = 0;
    for (let i = 0; i < obj.bloques.length; i++) {
      if ((obj.bloques[i].paginas || 1) >= pagObj && (obj.bloques[i].paginas || 1) > (obj.bloques[idxBase].paginas || 1)) {
        idxBase = i;
      }
    }

    const idSplit = Date.now().toString().slice(-5);
    const pagsBase = await dividirPdfEnPaginasIndividuales(obj.bloques[idxBase].rutaPdf, 'base_' + idSplit);
    const pagsAdjuntas = [];
    for (let i = 0; i < obj.bloques.length; i++) {
      if (i === idxBase) continue;
      const pAdj = await dividirPdfEnPaginasIndividuales(obj.bloques[i].rutaPdf, 'adj_' + i + '_' + idSplit);
      pagsAdjuntas.push(...pAdj);
    }

    const rutaBlanca = await asegurarHojaBlancaPDF();

    if (pagsBase.length > 0 && pagsAdjuntas.length > 0 && rutaBlanca) {
      const targetIdx = Math.min(Math.max(1, pagObj), pagsBase.length);
      const secuencia = [];

      if (restoNormal) {
        for (let p = 1; p <= pagsBase.length; p++) {
          const archivoPagBase = pagsBase[p - 1];
          if (p === targetIdx) {
            secuencia.push(archivoPagBase);
            secuencia.push(pagsAdjuntas[0]);
            for (let a = 1; a < pagsAdjuntas.length; a++) {
              secuencia.push(pagsAdjuntas[a]);
              if (secuencia.length % 2 === 1 && p < pagsBase.length) secuencia.push(rutaBlanca);
            }
          } else {
            secuencia.push(archivoPagBase);
            if (p < pagsBase.length) secuencia.push(rutaBlanca);
          }
        }
      } else {
        for (let p = 1; p <= pagsBase.length; p++) {
          const archivoPagBase = pagsBase[p - 1];
          if (p === targetIdx) {
            if (secuencia.length % 2 === 1) secuencia.push(rutaBlanca);
            secuencia.push(archivoPagBase);
            for (let a = 0; a < pagsAdjuntas.length; a++) secuencia.push(pagsAdjuntas[a]);
          } else {
            secuencia.push(archivoPagBase);
          }
        }
      }

      const okSel = await unirArchivosPDF(secuencia, obj.archivo);
      pagsBase.concat(pagsAdjuntas).forEach(f => { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {} });
      try { if (fs.existsSync(rutaSoloReales)) fs.unlinkSync(rutaSoloReales); } catch (e) {}
      if (okSel) return true;
    }
    pagsBase.concat(pagsAdjuntas).forEach(f => { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {} });
  }

  fs.renameSync(rutaSoloReales, obj.archivo);
  return true;
}

async function asegurarDosCarasEnObjeto(obj) {
  if (!obj || !obj.archivo || !fs.existsSync(obj.archivo)) return false;
  if (obj.esImagen && obj.tamano === 'credencial') obj.dobleCara = false;

  if (!obj.dobleCara) {
    if (obj.archivoOriginalUnaCara && fs.existsSync(obj.archivoOriginalUnaCara)) {
      try {
        fs.copyFileSync(obj.archivoOriginalUnaCara, obj.archivo);
        const tintaRest = await analizarTintaPDF(obj.archivo, 1);
        obj.paginas = tintaRest.paginas;
        obj.paginasTotalesArchivo = tintaRest.paginas;
        obj.detallesPorPagina = tintaRest.detallesPorPagina;
        obj.costoBN = tintaRest.totalBNPorJuego;
        obj.costoColor = tintaRest.totalColorPorJuego;
        obj.resumenColor = tintaRest.resumenNiveles;
      } catch (e) {}
    }
    return true;
  }

  if (obj.esImagen && obj.rutasOriginales && obj.rutasOriginales.length === 1 && obj.paginas === 1) {
    const okImg = await convertirImagenesAPdfSimple(obj.rutasOriginales, obj.archivo, obj.tamano || 'completa', !!obj.modoEscaner, true, true, obj.recortesIne || {});
    if (okImg) {
      const tintaImg = await analizarTintaPDF(obj.archivo, 2);
      obj.paginas = tintaImg.paginas;
      obj.paginasTotalesArchivo = tintaImg.paginas;
      obj.detallesPorPagina = tintaImg.detallesPorPagina;
      obj.costoBN = tintaImg.totalBNPorJuego;
      obj.costoColor = tintaImg.totalColorPorJuego;
      obj.resumenColor = tintaImg.resumenNiveles;
      return true;
    }
  }

  if (obj.paginas === 1 && (!obj.bloques || obj.bloques.length <= 1)) {
    const respaldo1Cara = obj.archivo + '_1cara_orig.pdf';
    if (!obj.archivoOriginalUnaCara || !fs.existsSync(obj.archivoOriginalUnaCara)) {
      try {
        fs.copyFileSync(obj.archivo, respaldo1Cara);
        obj.archivoOriginalUnaCara = respaldo1Cara;
      } catch (e) {}
    }
    const tempDup = obj.archivo + '_dup2.pdf';
    const origen = (obj.archivoOriginalUnaCara && fs.existsSync(obj.archivoOriginalUnaCara)) ? obj.archivoOriginalUnaCara : obj.archivo;
    const okGs = await unirArchivosPDF([origen, origen], tempDup);
    if (okGs && fs.existsSync(tempDup)) {
      fs.renameSync(tempDup, obj.archivo);
      const tintaDup = await analizarTintaPDF(obj.archivo, 2);
      obj.paginas = tintaDup.paginas;
      obj.paginasTotalesArchivo = tintaDup.paginas;
      obj.detallesPorPagina = tintaDup.detallesPorPagina;
      obj.costoBN = tintaDup.totalBNPorJuego;
      obj.costoColor = tintaDup.totalColorPorJuego;
      obj.resumenColor = tintaDup.resumenNiveles;
      return true;
    }
  }
  return true;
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
    return { mimetype: meta.mimetype || 'image/jpeg', data: cleanB64, filename: meta.filename || 'foto.jpg' };
  }
  return null;
}

function crearPdfDesdeJpgBuffer(jpegBuffer, widthPx, heightPx, esHorizontal) {
  const pageW = esHorizontal ? 792 : 612;
  const pageH = esHorizontal ? 612 : 792;
  const contentStr = 'q\n' + pageW + ' 0 0 ' + pageH + ' 0 0 cm\n/Im0 Do\nQ\n';
  const contentBuf = Buffer.from(contentStr, 'ascii');
  const obj1 = Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'ascii');
  const obj2 = Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'ascii');
  const obj3 = Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH + '] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n', 'ascii');
  const obj4Head = Buffer.from('4 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + widthPx + ' /Height ' + heightPx + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpegBuffer.length + ' >>\nstream\n', 'ascii');
  const obj4 = Buffer.concat([obj4Head, jpegBuffer, Buffer.from('\nendstream\nendobj\n', 'ascii')]);
  const obj5 = Buffer.concat([Buffer.from('5 0 obj\n<< /Length ' + contentBuf.length + ' >>\nstream\n', 'ascii'), contentBuf, Buffer.from('\nendstream\nendobj\n', 'ascii')]);
  const objs = [obj1, obj2, obj3, obj4, obj5];
  const header = Buffer.from('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n', 'binary');
  const chunks = [header];
  const offsets = [];
  let currentOffset = header.length;
  for (const o of objs) { offsets.push(currentOffset); chunks.push(o); currentOffset += o.length; }
  let xref = 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  for (const off of offsets) xref += String(off).padStart(10, '0') + ' 00000 n \n';
  xref += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + currentOffset + '\n%%EOF\n';
  chunks.push(Buffer.from(xref, 'ascii'));
  return Buffer.concat(chunks);
}

function convertirImagenesAPdfSimple(rutasImagenes, rutaPdfSalida, tamano = 'completa', escaner = false, duplex = false, duplicarUnica = false, recortes = {}) {
  return new Promise((resolve) => {
    const esCredencial = (tamano === 'credencial');
    const proc = execFile('python3', [PY_IMG_PDF_SCRIPT], { timeout: 15000 }, (err, stdout) => {
      if (!err && stdout.includes('OK') && fs.existsSync(rutaPdfSalida)) return resolve(true);
      try {
        const jpgBuf = fs.readFileSync(rutasImagenes[0]);
        fs.writeFileSync(rutaPdfSalida, crearPdfDesdeJpgBuffer(jpgBuf, 1275, 1650, false));
        return resolve(true);
      } catch (e) { return resolve(false); }
    });
    proc.stdin.write(JSON.stringify({
      imagenes: rutasImagenes,
      out_pdf: rutaPdfSalida,
      tamano,
      escaner: !!escaner,
      duplex: esCredencial ? false : !!duplex,
      duplicar_unica: esCredencial ? false : !!duplicarUnica,
      recortes: recortes || {}
    }));
    proc.stdin.end();
  });
}

function detectarTamanoImagen(texto) {
  const t = (texto || '').toLowerCase().trim();
  if (!t) return null;
  if (/\b(cuarto de hoja|un cuarto|1\/4|cuarto|chica|peque[ñn]a|chiquita)\b/.test(t)) return 'cuarto';
  if (/\b(media hoja|mitad de hoja|a la mitad|media p[aá]gina|mediana|1\/2|media)\b/.test(t)) return 'media';
  if (/\b(hoja completa|toda la hoja|toda la p[aá]gina|tama[ñn]o carta|carta completa|en toda|completa|grande)\b/.test(t)) return 'completa';
  if (/\b(credencial|credenciales|ine|ife|identificaci[oó]n|licencia|tarjeta)\b/.test(t)) return 'credencial';
  return null;
}

function detectarDecisionDuplexOIne(texto) {
  const t = (texto || '').toLowerCase().trim();
  if (/\b(misma|duplicada|duplicar|esa misma|repetir|igual|solo esa|solo un lado|un solo lado|as[ií] nom[aá]s|no tengo otra|ambos lados esa|solo tengo esa)\b/.test(t)) return 'duplicar';
  if (/\b(otra|enviar otra|mando otra|ahorita te mando|voy a mandar|falta la de atr[aá]s|reverso|segunda|espera|otro archivo)\b/.test(t)) return 'otra';
  return null;
}

function detectarEsperaMasArchivos(texto) {
  const t = (texto || '').toLowerCase().trim();
  return /\b(espera|esp[eé]rame|aguanta|ahorita te mando|voy a mandar|te mando otro|falta otro|falta una|faltan|agregar otro|juntar|juntarlo|unir|unirlo|adjuntar)\b/i.test(t);
}

function detectarDuplexSelectivo(texto) {
  const t = (texto || '').toLowerCase().trim();
  if (!t) return null;
  let pagObj = null;
  const m1 = t.match(/(?:p[aá]gina|pag|hoja)\s*(\d+).*(?:duplex|d[uú]plex|ambos lados|doble cara|atras|atr[aá]s|reverso|detr[aá]s|delante|con la imagen|con la foto|con el otro|junto)/i);
  const m2 = t.match(/(?:detr[aá]s|atras|atr[aá]s|reverso|ambos lados|duplex|d[uú]plex|doble cara).*?(?:p[aá]gina|pag|hoja)\s*(\d+)/i);
  if (m1) pagObj = parseInt(m1[1], 10);
  else if (m2) pagObj = parseInt(m2[1], 10);
  if (!pagObj || pagObj < 1) return null;

  let restoNormal = true;
  if (/(?:dem[aá]s|resto|todas las dem[aá]s|otras)\s+(?:tambi[eé]n\s+)?(?:en\s+|salgan\s+)?(?:duplex|d[uú]plex|ambos lados|doble cara)/i.test(t)) {
    restoNormal = false;
  }
  return { paginaObjetivo: pagObj, restoNormal };
}

const NOMBRES_TAMANO = {
  completa: 'Hoja completa',
  media: 'Media hoja',
  cuarto: 'Un cuarto de hoja',
  credencial: 'Tamaño credencial (INE)'
};

function detectarTipoArchivo(mimetype, filename) {
  const mime = (mimetype || '').toLowerCase();
  const ext = path.extname(filename || '').toLowerCase();
  if (mime.includes('pdf') || ext === '.pdf') return { categoria: 'pdf', ext: '.pdf', etiqueta: 'PDF' };
  if (mime.includes('image') || ['.jpg', '.jpeg', '.png', '.webp', '.bmp'].includes(ext)) return { categoria: 'imagen', ext: '.jpg', etiqueta: 'imagen' };
  if (mime.includes('word') || mime.includes('officedocument.wordprocessingml') || ['.doc', '.docx', '.odt', '.rtf'].includes(ext)) return { categoria: 'office', ext: ext || '.docx', etiqueta: 'documento de Word' };
  if (mime.includes('presentation') || mime.includes('powerpoint') || ['.ppt', '.pptx', '.odp'].includes(ext)) return { categoria: 'office', ext: ext || '.pptx', etiqueta: 'presentacion de PowerPoint' };
  if (mime.includes('spreadsheet') || mime.includes('excel') || ['.xls', '.xlsx', '.ods', '.csv'].includes(ext)) return { categoria: 'office', ext: ext || '.xlsx', etiqueta: 'hoja de Excel' };
  if (mime.includes('text/plain') || ext === '.txt') return { categoria: 'office', ext: '.txt', etiqueta: 'archivo de texto' };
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
    execFile('gs', ['-q', '-sDEVICE=ppmraw', '-r45', '-o', '-', rutaPdf], { encoding: 'buffer', maxBuffer: 60 * 1024 * 1024, timeout: 25000 }, (err, stdout) => {
      if (err || !stdout || stdout.length < 20) {
        return resolve({
          paginas: numPaginasFallback,
          detallesPorPagina: Array.from({ length: numPaginasFallback }, () => ({ precioColor: PRECIO_COLOR_MED, pctColor: 35.0, nivel: 'Media hoja color' })),
          totalColorPorJuego: numPaginasFallback * PRECIO_COLOR_MED,
          totalBNPorJuego: numPaginasFallback * PRECIO_BN,
          promedioColorPct: 35.0,
          esTotalmenteBN: false,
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
          if (Math.max(r, g, b) - Math.min(r, g, b) > 15) colorPixels += 1.0;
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
          esTotalmenteBN: false,
          resumenNiveles: '$' + PRECIO_COLOR_MED.toFixed(2) + ' c/u'
        });
      }

      const pags = detalles.length;
      const esTotalmenteBN = detalles.every(d => d.pctColor < 0.35);
      const sumaColor = detalles.reduce((a, d) => a + d.precioColor, 0);
      const promPct = detalles.reduce((a, d) => a + d.pctColor, 0) / pags;
      const resumenNiveles = esTotalmenteBN
        ? 'Documento 100% B/N'
        : (pags === 1 ? (detalles[0].nivel + ' (' + detalles[0].pctColor + '% tinta)') : (promPct.toFixed(0) + '% tinta prom.'));

      resolve({
        paginas: pags,
        detallesPorPagina: detalles,
        totalColorPorJuego: sumaColor,
        totalBNPorJuego: pags * PRECIO_BN,
        promedioColorPct: Number(promPct.toFixed(1)),
        esTotalmenteBN,
        resumenNiveles
      });
    });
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
    let todasBN = true;
    for (const numPag of paginasSeleccionadas) {
      const det = sesion.detallesPorPagina[numPag - 1];
      sumaCol += det ? det.precioColor : PRECIO_COLOR_MED;
      if (!det || det.pctColor >= 0.35) todasBN = false;
    }
    sesion.costoColor = sumaCol;
    sesion.esTotalmenteBN = todasBN;
  } else {
    sesion.costoColor = sesion.paginas * PRECIO_COLOR_MED;
  }
  return true;
}

// ============================================================================
// CONEXION ULTRARRAPIDA A GEMINI AI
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
  if (match) { try { return JSON.parse(match[0]); } catch (e2) {} }
  return null;
}

async function peticionHttpGemini(mod, clave, promptCompleto, esperarJson, timeoutMs) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + mod + ':generateContent?key=' + clave;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const genConfig = { temperature: 0.25 };
  if (esperarJson) genConfig.responseMimeType = 'application/json';

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: promptCompleto }] }], generationConfig: genConfig })
    });
    clearTimeout(timer);
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const msgErr = (errData && errData.error && errData.error.message) ? errData.error.message : ('HTTP ' + res.status);
      return { ok: false, status: res.status, error: res.status + ': ' + msgErr, rawMessage: msgErr };
    }
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (rawText) return { ok: true, texto: rawText, modelo: mod };
    return { ok: false, status: 500, error: 'Respuesta vacia de Gemini', rawMessage: '' };
  } catch (e) {
    clearTimeout(timer);
    const esTimeout = (e.name === 'AbortError');
    return { ok: false, status: esTimeout ? 503 : 500, error: esTimeout ? 'Timeout superado' : e.message, rawMessage: '' };
  }
}

async function llamarEndpointGemini(apiKey, promptCompleto, esperarJson = true) {
  const clave = (apiKey || GEMINI_API_KEY_NATIVA).trim();
  const modelosVigentes = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3.0-flash', 'gemini-3.0-flash-lite'];
  const candidatos = modeloGeminiCache ? [modeloGeminiCache, ...modelosVigentes] : modelosVigentes;
  const modelos = [...new Set(candidatos)].filter(m => !modelosObsoletos.has(m));
  let ultimoError = '';

  for (let i = 0; i < modelos.length; i++) {
    const mod = modelos[i];
    if (modelosObsoletos.has(mod)) continue;
    const r = await peticionHttpGemini(mod, clave, promptCompleto, esperarJson, 6500);
    if (r.ok) { modeloGeminiCache = mod; return r; }
    ultimoError = r.error;
    if (r.status === 404) {
      modelosObsoletos.add(mod);
      if (modeloGeminiCache === mod) modeloGeminiCache = null;
      const mSugerido = (r.rawMessage || '').match(/models\/(gemini-[a-z0-9.-]+)/i);
      if (mSugerido && mSugerido[1]) {
        const sugerido = mSugerido[1];
        modelosObsoletos.delete(sugerido);
        if (!modelos.includes(sugerido)) modelos.splice(i + 1, 0, sugerido);
      }
      continue;
    }
    if (modeloGeminiCache === mod) modeloGeminiCache = null;
  }

  try {
    const ctrlList = new AbortController();
    const tList = setTimeout(() => ctrlList.abort(), 4500);
    const listRes = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + clave, { signal: ctrlList.signal });
    clearTimeout(tList);
    if (listRes.ok) {
      const listData = await listRes.json();
      const encontrados = (listData.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && /flash/i.test(m.name))
        .map(m => m.name.replace(/^models\//, ''))
        .filter(m => !modelosObsoletos.has(m))
        .reverse();
      for (const modDesc of encontrados) {
        const r2 = await peticionHttpGemini(modDesc, clave, promptCompleto, esperarJson, 6500);
        if (r2.ok) { modeloGeminiCache = modDesc; return r2; }
        if (r2.status === 404) modelosObsoletos.add(modDesc);
        else ultimoError = r2.error;
      }
    }
  } catch (e) {}

  return { ok: false, error: ultimoError || 'Error de conexion con Gemini' };
}

async function probarConexionGemini() {
  const key = (config.geminiApiKey || GEMINI_API_KEY_NATIVA).trim();
  return await llamarEndpointGemini(key, 'Responde unicamente este JSON: {"ok":true}', true);
}

function detectarConsultaProductoAjeno(texto) {
  const t = (texto || '').toLowerCase();
  return /\b(venden|tienen|manejan|hay|precio de|cuanto cuesta un|cuánto cuesta un)\b.*\b(mouse|raton|ratón|teclado|usb|memoria|cable|hdmi|audifonos|audífonos|cargador|funda|cartulina|pluma|lapiz|lápiz|cuaderno|libreta|folder|engargolado|enmicado|curp|acta)\b/i.test(t);
}

function detectarIntencionEdicion(texto) {
  const t = (texto || '').toLowerCase();
  return /\b(escaner|esc[aá]ner|aclarar|limpiar fondo|blanquear|editar|edici[oó]n|recortar|acomodar|ajustar|quitar fondo|mejorar)\b/i.test(t);
}

function detectarModoImpresion(texto, yaTieneModo = false) {
  const t = (texto || '').toLowerCase().trim();
  if (!t) return null;

  const sinNegaciones = t
    .replace(/\bno\s+(?:en\s+|a\s+)?(?:b[l]?anco y negro|bn|b\/n|negro)\b/g, '')
    .replace(/\bno\s+(?:en\s+|a\s+)?color(?:es)?\b/g, '');

  const mencionaColor = /(\bcolor\b|a color|colores)/.test(sinNegaciones);
  const mencionaBN = /(b[l]?anco y negro|\bbn\b|b\/n|b y n|escala de grises|\bnegro\b)/.test(sinNegaciones);

  if (mencionaColor && !mencionaBN) return 'Color';
  if (mencionaBN && !mencionaColor) return 'Blanco y Negro';

  if (mencionaColor && mencionaBN) {
    if (/(dije|quiero|ped[ií]|prefiero|mejor|sea)\s+(?:a\s+|en\s+)?color/.test(t)) return 'Color';
    if (/(dije|quiero|ped[ií]|prefiero|mejor|sea)\s+(?:en\s+|a\s+)?(?:blanco y negro|bn|b\/n)/.test(t)) return 'Blanco y Negro';
  }

  if (!yaTieneModo) {
    if (t === '1') return 'Blanco y Negro';
    if (t === '2') return 'Color';
  }
  return null;
}

function detectarConfirmacionSimple(texto) {
  const t = (texto || '').toLowerCase().trim();
  return /\b(s[ií]+|asi|as[ií]|normal|est[aá] bien|ok|okay|va|sale|dale|adelante|imprimelo|impr[ií]melo|mandalo|m[aá]ndalo|listo|por favor|genera|codigo|c[oó]digo|eso es todo|ser[ií]a todo|solo eso|solamente eso|nada m[aá]s|no gracias|as[ií] mero)\b/i.test(t);
}

function detectarDuplex(texto, esCredencial = false) {
  if (esCredencial) return false;
  const t = (texto || '').toLowerCase();
  if (/\b(credencial|credenciales|ine|ife|identificaci[oó]n)\b/.test(t)) return false;
  if (/\b(doble cara|ambos lados|por los dos lados|los dos lados|adelante y atr[aá]s|por delante y por detr[aá]s|frente y vuelta|por atr[aá]s y por adelante|duplex|d[uú]plex|2 lados|dos caras|ambas caras)\b/i.test(t)) {
    return true;
  }
  if (/\b(una cara|un solo lado|por un lado|solo frente|1 lado|normal a una cara|no duplex|no d[uú]plex)\b/i.test(t)) {
    return false;
  }
  return null;
}

function detectarCopiasYRangoOpcional(texto) {
  const t = (texto || '').toLowerCase().trim();
  const palabrasNum = { 'una': 1, 'uno': 1, 'dos': 2, 'tres': 3, 'cuatro': 4, 'cinco': 5, 'seis': 6, 'siete': 7, 'ocho': 8, 'nueve': 9, 'diez': 10 };
  let rangoDetectado = null, copiasDetectadas = null;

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
  if (mSoloRango) rangoDetectado = mSoloRango[1].replace(/\s*(?:a\s*la|al)\s*/gi, '-').replace(/\s+/g, '');

  const mCopiasGen = t.match(/\b(\d+|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s*(?:copia|copias|juego|juegos|tanto|tantos|veces)\b/i);
  if (mCopiasGen) {
    const cRaw = mCopiasGen[1].toLowerCase();
    copiasDetectadas = palabrasNum[cRaw] || parseInt(cRaw, 10);
  }
  return { copias: copiasDetectadas, rango: rangoDetectado };
}

function faltaDecisionDuplexEnUnaPagina(sesion) {
  if (!sesion || !sesion.dobleCara) return false;
  if (sesion.bloques && sesion.bloques.length > 1) return false;
  if (sesion.esImagen && sesion.tamano === 'credencial') return false;
  if (sesion.esImagen) return (sesion.rutasOriginales && sesion.rutasOriginales.length === 1 && !sesion.modoDuplexUnaPagina);
  return (sesion.paginas === 1 && !sesion.modoDuplexUnaPagina);
}

function faltaSegundaFotoDeIne(sesion) {
  if (!sesion || !sesion.esImagen || !sesion.esIneDetectada) return false;
  if (sesion.tamano !== 'credencial') return false;
  if (sesion.clienteAceptoUnSoloLadoIne) return false;
  return (!sesion.rutasOriginales || sesion.rutasOriginales.length < 2);
}

function obtenerUltimoPinPendienteCliente(chatId) {
  const pines = Object.keys(ordenes).reverse();
  for (const p of pines) {
    if (ordenes[p] && ordenes[p].cliente === chatId) return p;
  }
  return null;
}

function respuestaHumanaRespaldo(mensajeUsuario, sesionActiva) {
  const t = (mensajeUsuario || '').toLowerCase().trim();
  const { fecha, hora } = obtenerFechaHoraActual();

  if (/(que hora|qué hora|que dia|qué día|fecha de hoy)/.test(t)) {
    return { respuesta: 'Hoy es *' + fecha + '* y son las *' + hora + '*. 😊 ¿En qué te puedo ayudar?', modo: null, copias: 1, tamano: null, listo: false };
  }

  if (sesionActiva) {
    const pags = sesionActiva.paginas || 1;
    const copias = sesionActiva.copias || 1;
    const esSoloImagen = (sesionActiva.esImagen && (!sesionActiva.bloques || sesionActiva.bloques.length === 1));

    if (sesionActiva.esperandoMasArchivos) {
      return { respuesta: '¡Claro que sí! Aquí te espero, envíame el otro archivo o imagen para juntarlo en tu pedido. 😊', modo: sesionActiva.modo, copias, tamano: sesionActiva.tamano, listo: false };
    }

    if (faltaSegundaFotoDeIne(sesionActiva)) {
      const preguntaModoIne = !sesionActiva.modo ? ' y dime si la vas a querer en *blanco y negro* o a *color*' : '';
      return {
        respuesta: '¡Listo! Detecté que tu imagen es una credencial *INE*, así que te la pondré recortada en *tamaño credencial* en la misma hoja (a menos que desees cambiarlo). 😊\n\nOcupo que me envíes las *dos fotos (por delante y por detrás) de tu INE* para acomodártelas en la misma cara de la hoja' + preguntaModoIne + '.',
        modo: sesionActiva.modo, copias, tamano: 'credencial', listo: false
      };
    }

    if (faltaDecisionDuplexEnUnaPagina(sesionActiva)) {
      return { respuesta: 'Como lo pediste por ambos lados y tu archivo tiene *1 sola página*: ¿quieres imprimir *esta misma página en ambos lados*, o vas a *enviar otro archivo/foto* para la parte de atrás? 😊', modo: sesionActiva.modo, copias, tamano: sesionActiva.tamano, listo: false };
    }

    if (esSoloImagen) {
      const tieneTam = !!(sesionActiva.tamano && sesionActiva.tamanoConfirmadoPorCliente);
      if (tieneTam && sesionActiva.modo) {
        return { respuesta: '¡Perfecto!', modo: sesionActiva.modo, copias, tamano: sesionActiva.tamano, listo: true };
      }
      if (sesionActiva.esIneDetectada && tieneTam && !sesionActiva.modo) {
        return {
          respuesta: '¡Listo! Detecté que tus imágenes son de tu credencial *INE*, así que ya las recorté y acomodé por delante y por detrás en *tamaño credencial* en la misma hoja (a menos que la prefieras en otro tamaño). 😊 ¿La quieres imprimir en *blanco y negro* o a *color*?',
          modo: null, copias, tamano: 'credencial', listo: false
        };
      }
      if (!tieneTam && !sesionActiva.modo) {
        return { respuesta: '¡Listo! Recibí tu ' + sesionActiva.etiqueta + '. 😊 ¿En qué *tamaño* te gustaría imprimirla (*hoja completa*, *media hoja*, *un cuarto de hoja* o *tamaño credencial*) y si la prefieres en *blanco y negro* o a *color*?', modo: null, copias, tamano: null, listo: false };
      }
      if (tieneTam && !sesionActiva.modo) {
        return { respuesta: 'Anotado en *' + NOMBRES_TAMANO[sesionActiva.tamano] + '*. 👌 ¿La imprimimos en *blanco y negro* o a *color*?', modo: null, copias, tamano: sesionActiva.tamano, listo: false };
      }
      return { respuesta: 'Anotado en *' + sesionActiva.modo + '*. 👌 ¿En qué *tamaño* la quieres en la hoja (*hoja completa*, *media hoja*, *un cuarto de hoja* o *tamaño credencial*)?', modo: sesionActiva.modo, copias, tamano: null, listo: false };
    }

    if (!sesionActiva.modo) {
      return { respuesta: '¡Listo! Recibí tu ' + sesionActiva.etiqueta + ' (*' + pags + ' pág/s*). 😊 ¿Lo quieres imprimir en *blanco y negro* o a *color*?', modo: null, copias, tamano: null, listo: false };
    }
    if (!sesionActiva.confirmadoAlgoMas) {
      return { respuesta: 'Detecté tu ' + sesionActiva.etiqueta + ' (*' + pags + ' pág/s* en *' + sesionActiva.modo + '*). 😊 Antes de generarte tu código PIN, ¿solamente sería esa impresión así o vas a agregar algún archivo extra / hacer algo más con este documento?', modo: sesionActiva.modo, copias, tamano: null, listo: false };
    }
    return { respuesta: '¡Perfecto!', modo: sesionActiva.modo, copias, tamano: null, listo: true };
  }

  return { respuesta: '¡Hola! 👋 Pásame tu archivo o foto (*PDF, Word, PowerPoint, Excel o Imagen*) para prepararlo e imprimirlo.', modo: null, copias: 1, tamano: null, listo: false };
}

// ============================================================================
// CONSULTA A GEMINI AI
// ============================================================================
async function consultarIA(chatId, mensajeUsuario, sesionActiva, recienSubioArchivo = false) {
  await mostrarEscribiendo(chatId);
  if (!historialChat[chatId]) historialChat[chatId] = [];
  historialChat[chatId].push({ role: 'Cliente', content: mensajeUsuario });
  if (historialChat[chatId].length > 10) historialChat[chatId].shift();

  const pidioEdicionEnEsteTurno = detectarIntencionEdicion(mensajeUsuario);
  const tamDetectadoPorRegex = detectarTamanoImagen(mensajeUsuario);
  const esCredencial = (tamDetectadoPorRegex === 'credencial') || !!(sesionActiva && sesionActiva.tamano === 'credencial');
  const opc = detectarCopiasYRangoOpcional(mensajeUsuario);
  const dupRegex = detectarDuplex(mensajeUsuario, esCredencial);
  const dupSelRegex = detectarDuplexSelectivo(mensajeUsuario);
  const modoRegex = detectarModoImpresion(mensajeUsuario, !!(sesionActiva && sesionActiva.modo));
  const confSimple = detectarConfirmacionSimple(mensajeUsuario);
  const pideEspera = detectarEsperaMasArchivos(mensajeUsuario);

  if (sesionActiva) {
    let requiereRegenerar = false;

    if (pideEspera && !confSimple) {
      sesionActiva.esperandoMasArchivos = true;
      sesionActiva.confirmadoAlgoMas = false;
    } else if (confSimple || modoRegex || tamDetectadoPorRegex || dupSelRegex || typeof dupRegex === 'boolean') {
      sesionActiva.esperandoMasArchivos = false;
    }

    if (/\b(escaner|esc[aá]ner|aclarar|limpiar fondo|blanquear)\b/i.test(mensajeUsuario)) {
      sesionActiva.modoEscaner = true;
      requiereRegenerar = true;
    }

    if (tamDetectadoPorRegex) {
      if (tamDetectadoPorRegex !== sesionActiva.tamano) {
        sesionActiva.tamano = tamDetectadoPorRegex;
        if (sesionActiva.bloques) {
          sesionActiva.bloques.forEach(b => { if (b.tipo === 'imagen') b.tamano = tamDetectadoPorRegex; });
        }
        requiereRegenerar = true;
      }
      sesionActiva.tamanoConfirmadoPorCliente = true;
      if (tamDetectadoPorRegex === 'credencial') {
        sesionActiva.dobleCara = false;
      } else {
        sesionActiva.clienteAceptoUnSoloLadoIne = true;
      }
    }

    if (sesionActiva.esIneDetectada && /\b(solo esa|solo un lado|un solo lado|as[ií] nom[aá]s|no tengo la otra|solo tengo esa)\b/i.test(mensajeUsuario)) {
      sesionActiva.clienteAceptoUnSoloLadoIne = true;
    }

    if (dupSelRegex) {
      sesionActiva.duplexSelectivo = dupSelRegex;
      sesionActiva.dobleCara = true;
      requiereRegenerar = true;
    } else if (!esCredencial && typeof dupRegex === 'boolean') {
      if (dupRegex === false) sesionActiva.duplexSelectivo = null;
      if (dupRegex !== sesionActiva.dobleCara) {
        sesionActiva.dobleCara = dupRegex;
        requiereRegenerar = true;
      }
    }

    if (sesionActiva.dobleCara && !esCredencial) {
      const decDup = detectarDecisionDuplexOIne(mensajeUsuario);
      if (decDup && decDup !== sesionActiva.modoDuplexUnaPagina) {
        sesionActiva.modoDuplexUnaPagina = decDup;
        if (decDup === 'otra') sesionActiva.esperandoMasArchivos = true;
        requiereRegenerar = true;
      }
    }

    if (requiereRegenerar) {
      await ensamblarPdfCompuesto(sesionActiva);
    }

    if (opc.rango && opc.rango !== sesionActiva.rangoPaginas) aplicarRangoPaginasASesion(sesionActiva, opc.rango);
    if (opc.copias && opc.copias >= 1) sesionActiva.copias = opc.copias;
    if (modoRegex) sesionActiva.modo = modoRegex;

    if (!sesionActiva.esImagen && !recienSubioArchivo && !sesionActiva.esperandoMasArchivos) {
      if (sesionActiva.yaPreguntoAlgoMas && (confSimple || dupSelRegex || typeof dupRegex === 'boolean' || opc.copias || opc.rango)) {
        sesionActiva.confirmadoAlgoMas = true;
      } else if (/\b(solo eso|solamente eso|ser[ií]a todo|es todo|nada m[aá]s|dame el pin|genera el c[oó]digo)\b/i.test(mensajeUsuario)) {
        sesionActiva.confirmadoAlgoMas = true;
      }
    }
  }

  const { fecha, hora } = obtenerFechaHoraActual();
  const copiasActuales = sesionActiva ? (sesionActiva.copias || 1) : 1;
  const numBloques = (sesionActiva && sesionActiva.bloques) ? sesionActiva.bloques.length : 1;
  const esSoloImgPrompt = !!(sesionActiva && sesionActiva.esImagen && numBloques === 1);
  const numFotosActuales = (sesionActiva && sesionActiva.rutasOriginales) ? sesionActiva.rutasOriginales.length : 1;

  let instruccionEspecificaTurno = '';
  if (sesionActiva) {
    if (sesionActiva.esperandoMasArchivos) {
      instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA: El cliente dijo que enviara otro archivo para juntarlo. Dile amablemente que lo esperas y pon "listo": false.';
    } else if (faltaSegundaFotoDeIne(sesionActiva)) {
      instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (CREDENCIAL INE DETECTADA CON 1 SOLA FOTO): Dile al cliente que detectaste que su imagen es una credencial INE y que se la pondras recortada en tamano credencial (a menos que el cliente pida modificar el tamano), pero que ocupas que te envie las dos fotos (por delante y por detras de la INE) para poder imprimirsela en tamano credencial en la misma hoja (frente arriba a la izquierda y reverso arriba a la derecha).' + (!sesionActiva.modo ? ' Tambien preguntale si la querra en blanco y negro o a color.' : '') + ' NO menciones precios todavia y pon "listo": false.';
    } else if (faltaDecisionDuplexEnUnaPagina(sesionActiva)) {
      instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA: El cliente pidio duplex pero el archivo tiene 1 sola pagina. Preguntale si quiere imprimir esa misma pagina en ambos lados o si enviara otro archivo para la parte de atras. NO menciones precios todavia y pon "listo": false.';
    } else if (esSoloImgPrompt) {
      const tieneTam = !!(sesionActiva.tamano && sesionActiva.tamanoConfirmadoPorCliente);
      const tieneMod = !!sesionActiva.modo;
      if (sesionActiva.esIneDetectada && tieneTam && !tieneMod) {
        instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (INE CON 2 FOTOS): Dile al cliente que detectaste que sus fotos son de su credencial INE y que ya se las recortaste y acomodaste por delante y por detras en tamano credencial en la misma cara de la hoja (a menos que desee otro tamano). Preguntale unicamente si la quiere en blanco y negro o a color. NO des precios todavia y pon "listo": false.';
      } else if (!tieneTam && !tieneMod) {
        instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (IMAGEN NORMAL): Preguntale al cliente en que tamano quiere su ' + sesionActiva.etiqueta + ' en la hoja (hoja completa, media hoja, un cuarto de hoja o tamano credencial) y si la prefiere en blanco y negro o a color. PROHIBIDO DAR PRECIOS TODAVIA (para no confundirlo antes de saber el tamano). Pon "tamano": null y "listo": false.';
      } else if (!tieneTam && tieneMod) {
        instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (IMAGEN): El cliente ya eligio el modo (' + sesionActiva.modo + '), pero FALTA EL TAMANO. Preguntale de que tamano quiere su imagen en la hoja (hoja completa, media hoja, un cuarto de hoja o tamano credencial). PROHIBIDO DAR PRECIOS TODAVIA. Pon "tamano": null y "listo": false.';
      } else if (tieneTam && !tieneMod) {
        instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (IMAGEN): El cliente ya eligio el tamano (' + NOMBRES_TAMANO[sesionActiva.tamano] + '), pero FALTA EL MODO. Preguntale si la quiere en blanco y negro o a color. PROHIBIDO DAR PRECIOS TODAVIA. Pon "listo": false.';
      } else {
        instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (IMAGEN LISTA): Ya tenemos tamano (' + NOMBRES_TAMANO[sesionActiva.tamano] + ') y modo (' + sesionActiva.modo + ') y no falta otra foto de INE. Pon "listo": true para que el sistema le entregue su PIN junto con el precio exacto a pagar.';
      }
    } else {
      if (!sesionActiva.modo) {
        instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (DOCUMENTO CON COLOR): El documento tiene ' + sesionActiva.paginas + ' paginas y tiene color. NO preguntes tamano y NO des precios todavia. Preguntale si lo quiere imprimir en blanco y negro o a color. Pon "listo": false.';
      } else if (!sesionActiva.confirmadoAlgoMas) {
        if (sesionActiva.esTotalmenteBN && recienSubioArchivo) {
          instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (DOCUMENTO 100% BLANCO Y NEGRO): Dile al cliente que detectaste que su ' + sesionActiva.etiqueta + ' viene en blanco y negro (' + sesionActiva.paginas + ' paginas). NO preguntes color, NO preguntes tamano y NO des precios todavia. Preguntale de forma amable y breve antes de darle su PIN si solamente seria esa impresion asi o si va a enviar algun archivo extra / hacer algo mas con ese archivo. Pon "listo": false.';
        } else {
          instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (CONFIRMAR SI SERIA TODO EN DOCUMENTO): Ya sabemos que el documento (' + sesionActiva.etiqueta + ', ' + sesionActiva.paginas + ' caras) va en ' + sesionActiva.modo + '. Antes de generarle el PIN, preguntale de manera breve y natural si solamente seria eso o si desea enviar algun archivo extra / hacer algun ajuste adicional. NO des precios todavia y pon "listo": false.';
        }
      } else {
        instruccionEspecificaTurno = 'INSTRUCCION OBLIGATORIA (DOCUMENTO CONFIRMADO): El cliente ya confirmo que eso es todo. Pon "listo": true para entregarle su codigo PIN con el precio final.';
      }
    }
  }

  const estadoTexto = sesionActiva
    ? [
        '- Tipo de pedido: ' + (esSoloImgPrompt ? ('IMAGEN (' + numFotosActuales + ' foto/s recibidas)') : ('DOCUMENTO (' + sesionActiva.etiqueta + ', NO requiere tamano)')),
        sesionActiva.esIneDetectada ? ('- ¿Se detecto visualmente que es una Credencial INE de Mexico?: SI (Tamano credencial asignado por defecto en 1 sola cara; fotos de INE recibidas hasta ahora: ' + numFotosActuales + ' de 2)') : '- ¿Es credencial INE?: NO',
        '- Paginas/caras actuales: ' + sesionActiva.paginas + ' | Copias: ' + copiasActuales,
        '- ¿Viene 100% en Blanco y Negro?: ' + (sesionActiva.esTotalmenteBN ? 'SI' : 'NO (Tiene color)'),
        esSoloImgPrompt ? ('- Tamano elegido: ' + (sesionActiva.tamanoConfirmadoPorCliente && sesionActiva.tamano ? NOMBRES_TAMANO[sesionActiva.tamano] : 'NINGUNO AUN')) : '',
        '- Modo elegido: ' + (sesionActiva.modo || 'NINGUNO AUN'),
        '- Impresion duplex: ' + (sesionActiva.dobleCara ? (sesionActiva.duplexSelectivo ? ('Duplex selectivo en pag ' + sesionActiva.duplexSelectivo.paginaObjetivo) : 'Si (ambos lados)') : 'No (1 sola cara normal)'),
        '',
        instruccionEspecificaTurno
      ].filter(Boolean).join('\n')
    : 'El cliente aun NO ha enviado ningun archivo en esta sesion.';

  const promptCompleto = [
    'Eres el encargado humano (amable, atento, natural y conciso) que atiende el WhatsApp de la papeleria "' + NOMBRE_NEGOCIO + '" en Ciudad Demo (' + fecha + ', ' + hora + ').',
    'Horario: ' + HORARIO + '.',
    '',
    'REGLAS DE ORO:',
    '1. Contesta SIEMPRE de forma natural y breve (1 a 3 renglones). Sigue al pie de la letra la "INSTRUCCION OBLIGATORIA" del estado actual.',
    '2. PROHIBIDO DAR PRECIOS POR ADELANTADO: NO menciones precios ni costos en pesos mientras haces preguntas sobre el tamano, modo (B/N o color) o confirmacion, para no confundir al cliente. El precio exacto se le dara automaticamente junto con su codigo PIN cuando todo este listo (solo menciona tarifas si el cliente pregunta explicitamente "¿cuanto cuesta?").',
    '3. REGLA EXCLUSIVA DE CREDENCIAL INE: Si en el estado dice que se detecto una INE, informale al cliente que detectaste que su imagen es una INE y que se pondra en tamano credencial en la misma hoja (a menos que pida otro tamano). Si solo ha enviado 1 foto de la INE, dile que ocupas que te envie las dos fotos (por delante y por detras) para acomodarlas en la misma hoja (frente en la esquina superior izquierda y reverso en la esquina superior derecha, sin duplex).',
    '4. IMAGENES QUE NO SON INE (incluyendo otras credenciales): Pregunta en que tamano la quiere (hoja completa, media hoja, un cuarto de hoja o tamano credencial) y si la quiere en blanco y negro o a color, sin asumir tamano por tu cuenta y sin dar precios hasta el final.',
    '5. DOCUMENTOS (PDF, Word, Excel, PowerPoint): Nunca preguntes tamano. Si es 100% B/N salta la pregunta del color y pregunta si solo sera esa impresion o si agregara otro archivo / hara algo extra. Si tiene color, pregunta primero si B/N o Color y luego si seria todo.',
    '6. Si pide cancelar o empezar de cero, pon "cancelarPedido": true.',
    '',
    'ESTADO ACTUAL DEL PEDIDO:',
    estadoTexto,
    '',
    'HISTORIAL RECIENTE:',
    historialChat[chatId].map(h => h.role + ': ' + h.content).join('\n'),
    '',
    'Responde UNICAMENTE este objeto JSON:',
    '{',
    '  "respuesta": "tu respuesta natural y breve para el cliente (SIN precios por adelantado)",',
    '  "cancelarPedido": true | false,',
    '  "modo": "Blanco y Negro" | "Color" | null,',
    '  "copias": numero_entero_o_1,',
    '  "tamano": "completa" | "media" | "cuarto" | "credencial" | null,',
    '  "dobleCara": true | false | null,',
    '  "paginaDuplexSelectivo": numero_de_pagina_o_null,',
    '  "restoNormalDuplexSelectivo": true | false | null,',
    '  "modoDuplexUnaPagina": "duplicar" | "otra" | null,',
    '  "esperandoMasArchivos": true | false,',
    '  "confirmadoAlgoMas": true | false,',
    '  "listo": true | false',
    '}'
  ].join('\n');

  const apiKey = (config.geminiApiKey || GEMINI_API_KEY_NATIVA).trim();
  const resIA = await llamarEndpointGemini(apiKey, promptCompleto, true);

  if (resIA.ok) {
    const parsed = extraerJsonDeTexto(resIA.texto);
    if (parsed && parsed.respuesta) {
      if (parsed.cancelarPedido === true || /\b(he cancelado|qued[oó] cancelado|pedido cancelado)\b/i.test(parsed.respuesta)) {
        await cancelarTodoDelCliente(chatId, false);
        parsed.listo = false;
        return parsed;
      }

      if (sesionActiva) {
        let cambioEnPDF = false;
        const esSoloImg = (sesionActiva.esImagen && (!sesionActiva.bloques || sesionActiva.bloques.length === 1));

        if (esSoloImg && tamDetectadoPorRegex) {
          if (tamDetectadoPorRegex !== sesionActiva.tamano) {
            sesionActiva.tamano = tamDetectadoPorRegex;
            cambioEnPDF = true;
          }
          sesionActiva.tamanoConfirmadoPorCliente = true;
        } else if (esSoloImg && !sesionActiva.tamanoConfirmadoPorCliente) {
          sesionActiva.tamano = null;
          parsed.tamano = null;
        }

        if (typeof parsed.paginaDuplexSelectivo === 'number' && parsed.paginaDuplexSelectivo >= 1) {
          sesionActiva.duplexSelectivo = {
            paginaObjetivo: Math.floor(parsed.paginaDuplexSelectivo),
            restoNormal: parsed.restoNormalDuplexSelectivo !== false
          };
          sesionActiva.dobleCara = true;
          cambioEnPDF = true;
        }

        if (sesionActiva.esImagen && sesionActiva.tamano === 'credencial') {
          sesionActiva.dobleCara = false;
          parsed.dobleCara = false;
        } else if (typeof dupRegex === 'boolean' && dupRegex !== sesionActiva.dobleCara) {
          sesionActiva.dobleCara = dupRegex;
          if (!dupRegex) sesionActiva.duplexSelectivo = null;
          cambioEnPDF = true;
        } else if (!recienSubioArchivo && typeof parsed.dobleCara === 'boolean' && parsed.dobleCara !== sesionActiva.dobleCara && /duplex|d[uú]plex|lados|cara/i.test(mensajeUsuario)) {
          sesionActiva.dobleCara = parsed.dobleCara;
          cambioEnPDF = true;
        }

        if (sesionActiva.dobleCara && (parsed.modoDuplexUnaPagina === 'duplicar' || parsed.modoDuplexUnaPagina === 'otra')) {
          if (parsed.modoDuplexUnaPagina !== sesionActiva.modoDuplexUnaPagina) {
            sesionActiva.modoDuplexUnaPagina = parsed.modoDuplexUnaPagina;
            if (parsed.modoDuplexUnaPagina === 'otra') sesionActiva.esperandoMasArchivos = true;
            cambioEnPDF = true;
          }
        }

        if (parsed.esperandoMasArchivos === true && pideEspera) {
          sesionActiva.esperandoMasArchivos = true;
        }

        if (cambioEnPDF) await ensamblarPdfCompuesto(sesionActiva);

        if (modoRegex) {
          sesionActiva.modo = modoRegex;
        } else if (!recienSubioArchivo && (parsed.modo === 'Blanco y Negro' || parsed.modo === 'Color')) {
          sesionActiva.modo = parsed.modo;
        }
        if (typeof parsed.copias === 'number' && parsed.copias >= 1) sesionActiva.copias = Math.floor(parsed.copias);

        const esperandoDuplexDecision = faltaDecisionDuplexEnUnaPagina(sesionActiva);
        const esperandoOtraFotoIne = faltaSegundaFotoDeIne(sesionActiva);

        if (sesionActiva.esperandoMasArchivos || esperandoDuplexDecision || esperandoOtraFotoIne) {
          parsed.listo = false;
          if (esperandoOtraFotoIne && !/delante|detr[aá]s|atr[aá]s|dos fotos|ambos lados|otra foto/i.test(parsed.respuesta)) {
            parsed.respuesta = respuestaHumanaRespaldo(mensajeUsuario, sesionActiva).respuesta;
          }
        } else if (esSoloImg) {
          const imagenLista = !!(sesionActiva.tamano && sesionActiva.tamanoConfirmadoPorCliente && sesionActiva.modo);
          parsed.listo = imagenLista;
          if (!sesionActiva.tamanoConfirmadoPorCliente && !/tama[ñn]o|completa|media|cuarto|credencial/i.test(parsed.respuesta)) {
            parsed.respuesta = parsed.respuesta.trim() + ' ¿En qué tamaño la quieres en la hoja (hoja completa, media hoja, un cuarto o tamaño credencial)?';
          }
        } else {
          if (!sesionActiva.modo) {
            parsed.listo = false;
          } else if (!sesionActiva.confirmadoAlgoMas) {
            parsed.listo = false;
            sesionActiva.yaPreguntoAlgoMas = true;
          } else {
            parsed.listo = true;
          }
        }
      }

      if (pidioEdicionEnEsteTurno && !/recomendamos|editada|responsables/i.test(parsed.respuesta)) {
        parsed.respuesta = parsed.respuesta.trim() + '\n\n' + NOTA_AVISO_EDICION;
      }

      historialChat[chatId].push({ role: 'Asistente', content: parsed.respuesta });
      return parsed;
    }
  }

  const localRes = respuestaHumanaRespaldo(mensajeUsuario, sesionActiva);
  if (sesionActiva && !sesionActiva.esImagen && sesionActiva.modo && !sesionActiva.confirmadoAlgoMas) {
    sesionActiva.yaPreguntoAlgoMas = true;
  }
  historialChat[chatId].push({ role: 'Asistente', content: localRes.respuesta });
  return localRes;
}

// ============================================================================
// MODIFICACION FLEXIBLE, CANCELACION Y PROTECCION DE MODO EN PEDIDOS (#PIN)
// ============================================================================
async function modificarOrdenExistenteConIA(chatId, mensajeUsuario, pin) {
  const ord = ordenes[pin];
  if (!ord || !fs.existsSync(ord.archivo)) return false;

  await mostrarEscribiendo(chatId);

  if (detectarIntencionCancelar(mensajeUsuario)) {
    await cancelarTodoDelCliente(chatId, true);
    return true;
  }

  if (detectarIntencionDeshacerUnion(mensajeUsuario) && ord.bloques && ord.bloques.length > 1) {
    const quitado = ord.bloques.pop();
    try { if (quitado && quitado.rutaPdf && fs.existsSync(quitado.rutaPdf)) fs.unlinkSync(quitado.rutaPdf); } catch (e) {}
    ord.etiqueta = ord.bloques.map(b => b.etiqueta).join(' + ');
    if (ord.bloques.length === 1) ord.duplexSelectivo = null;
    await ensamblarPdfCompuesto(ord);
    ord.totalHojas = ord.paginas * (ord.copias || 1);
    const costoJ = ord.modo === 'Blanco y Negro' ? ord.costoBN : ord.costoColor;
    ord.total = Number((costoJ * (ord.copias || 1)).toFixed(2));
    guardarOrdenes();
    await enviar(
      chatId,
      '↩️ *¡Listo! Quité el último archivo que se había unido a tu pedido #' + pin + '*.\n' +
      '• *Archivo actual:* ' + ord.etiqueta + ' (' + ord.paginas + ' cara/s)\n' +
      '💰 *Total actualizado:* *$' + ord.total.toFixed(2) + ' MXN*'
    );
    if (config.grupoCaja) {
      await enviar(config.grupoCaja, '↩️ *ARCHIVO DESUNIDO EN #' + pin + '* ➔ Quedó en ' + ord.paginas + ' cara/s (*$' + ord.total.toFixed(2) + ' MXN*).');
    }
    return true;
  }

  const tamRegex = detectarTamanoImagen(mensajeUsuario);
  const esCred = (tamRegex === 'credencial') || (ord.esImagen && ord.tamano === 'credencial');
  const mRegex = detectarModoImpresion(mensajeUsuario, true);
  const dupRegex = detectarDuplex(mensajeUsuario, esCred);
  const dupSelRegex = detectarDuplexSelectivo(mensajeUsuario);
  const opcRegex = detectarCopiasYRangoOpcional(mensajeUsuario);
  const escRegex = /\b(escaner|esc[aá]ner|aclarar|limpiar fondo|blanquear)\b/i.test(mensajeUsuario);
  const decDupRegex = detectarDecisionDuplexOIne(mensajeUsuario);

  if (mRegex && mRegex === ord.modo && !tamRegex && typeof dupRegex !== 'boolean' && !dupSelRegex && !opcRegex.copias && !escRegex) {
    const msgReafirma =
      '✅ *¡No te preocupes!* Tu pedido *#' + pin + '* ya está registrado a *' + ord.modo + '* (*$' + ord.total.toFixed(2) + ' MXN*).\n' +
      'Solo menciona tu código *' + pin + '* en caja para imprimirlo. 😊';
    await enviar(chatId, msgReafirma);
    return true;
  }

  if (!historialChat[chatId]) historialChat[chatId] = [];
  historialChat[chatId].push({ role: 'Cliente', content: mensajeUsuario });
  if (historialChat[chatId].length > 10) historialChat[chatId].shift();

  if (detectarEsperaMasArchivos(mensajeUsuario) && !dupSelRegex) {
    ord.esperandoSegundoArchivo = true;
    guardarOrdenes();
    const msgEsp = '¡Claro que sí! Envíame por aquí el otro archivo o imagen y lo junto automáticamente en tu mismo pedido *#' + pin + '* para que salga todo junto. 😊';
    historialChat[chatId].push({ role: 'Asistente', content: msgEsp });
    await enviar(chatId, msgEsp);
    return true;
  }

  const promptMod = [
    'Eres el asistente de "' + NOMBRE_NEGOCIO + '". El cliente YA tiene el pedido #' + pin + ' en espera de impresion.',
    'Analiza si desea CANCELAR el pedido #' + pin + ', o MODIFICARLO (cambiar de modo, duplex en todo el PDF unido, tamano de imagen, copias o duplex selectivo).',
    'IMPORTANTE: Solo llena "nuevoModo" si el cliente pide cambiar a un modo DISTINTO al actual (' + ord.modo + ').',
    'DATOS ACTUALES DE #' + pin + ':',
    '- Trabajo: ' + ord.etiqueta + ' (' + (ord.bloques ? ord.bloques.length : 1) + ' archivo/s, ' + ord.paginas + ' caras)',
    '- Modo actual: ' + ord.modo + ' | Copias: ' + ord.copias + ' | Duplex: ' + (ord.dobleCara ? 'SI' : 'NO') + (ord.tamano ? (' | Tamano: ' + NOMBRES_TAMANO[ord.tamano]) : ''),
    '- Total: $' + ord.total.toFixed(2) + ' MXN',
    'MENSAJE DEL CLIENTE: "' + mensajeUsuario + '"',
    'Responde UNICAMENTE este JSON:',
    '{',
    '  "cancelarPedido": true | false,',
    '  "huboCambio": true | false,',
    '  "nuevoModo": "Blanco y Negro" | "Color" | null,',
    '  "nuevoDuplex": true | false | null,',
    '  "paginaDuplexSelectivo": numero_de_pagina_o_null,',
    '  "restoNormalDuplexSelectivo": true | false | null,',
    '  "modoDuplexUnaPagina": "duplicar" | "otra" | null,',
    '  "nuevoTamano": "completa" | "media" | "cuarto" | "credencial" | null,',
    '  "nuevasCopias": numero_entero_o_null,',
    '  "activarEscaner": true | false | null,',
    '  "respuesta": "respuesta amable y breve"',
    '}'
  ].join('\n');

  const apiKey = (config.geminiApiKey || GEMINI_API_KEY_NATIVA).trim();
  const resIA = await llamarEndpointGemini(apiKey, promptMod, true);
  const parsed = resIA.ok ? extraerJsonDeTexto(resIA.texto) : null;

  if (parsed && (parsed.cancelarPedido === true || /\b(he cancelado|qued[oó] cancelado|pedido cancelado)\b/i.test(parsed.respuesta || ''))) {
    await cancelarTodoDelCliente(chatId, true);
    return true;
  }

  const nuevoModo = mRegex || ((parsed && (parsed.nuevoModo === 'Blanco y Negro' || parsed.nuevoModo === 'Color') && /cambiar|c[aá]mbialo|mejor|p[aá]salo/i.test(mensajeUsuario)) ? parsed.nuevoModo : null);
  const nuevoTamano = tamRegex || ((parsed && ['completa', 'media', 'cuarto', 'credencial'].includes(parsed.nuevoTamano)) ? parsed.nuevoTamano : null);
  const seraCredencial = (nuevoTamano === 'credencial') || (!nuevoTamano && ord.esImagen && ord.tamano === 'credencial');
  const nuevoDuplexSel = (parsed && typeof parsed.paginaDuplexSelectivo === 'number' && parsed.paginaDuplexSelectivo >= 1)
    ? { paginaObjetivo: Math.floor(parsed.paginaDuplexSelectivo), restoNormal: parsed.restoNormalDuplexSelectivo !== false }
    : dupSelRegex;
  const nuevoDuplex = seraCredencial ? false : (nuevoDuplexSel ? true : ((typeof dupRegex === 'boolean') ? dupRegex : ((parsed && typeof parsed.nuevoDuplex === 'boolean') ? parsed.nuevoDuplex : null)));
  const nuevasCopias = opcRegex.copias || ((parsed && typeof parsed.nuevasCopias === 'number' && parsed.nuevasCopias >= 1) ? Math.floor(parsed.nuevasCopias) : null);
  const activarEscaner = escRegex || !!(parsed && parsed.activarEscaner === true);
  const decDuplex = decDupRegex || (parsed && parsed.modoDuplexUnaPagina);

  const huboAlgunCambio = !!(
    (nuevoModo && nuevoModo !== ord.modo) ||
    (typeof nuevoDuplex === 'boolean' && nuevoDuplex !== ord.dobleCara) ||
    nuevoDuplexSel ||
    (nuevoTamano && nuevoTamano !== ord.tamano) ||
    (nuevasCopias && nuevasCopias !== ord.copias) ||
    activarEscaner ||
    decDuplex === 'duplicar'
  );

  if (!huboAlgunCambio) {
    if (parsed && parsed.respuesta) {
      historialChat[chatId].push({ role: 'Asistente', content: parsed.respuesta });
      await enviar(chatId, parsed.respuesta);
      return true;
    }
    return false;
  }

  const tieneUnSoloArchivoDe1Pag = (!ord.bloques || ord.bloques.length <= 1) && ord.paginas === 1;
  if (!seraCredencial && (nuevoDuplex === true || ord.dobleCara === true) && tieneUnSoloArchivoDe1Pag && !decDuplex && !ord.archivoOriginalUnaCara) {
    ord.dobleCara = true;
    guardarOrdenes();
    const msgPreg = 'Para imprimir tu pedido *#' + pin + '* por ambos lados: como tiene *1 sola página*, ¿quieres imprimir *esa misma página en ambos lados*, o me vas a *enviar otro archivo/foto* para la parte de atrás? 😊';
    historialChat[chatId].push({ role: 'Asistente', content: msgPreg });
    await enviar(chatId, msgPreg);
    return true;
  }

  if (decDuplex === 'otra') {
    ord.dobleCara = true;
    ord.esperandoSegundoArchivo = true;
    guardarOrdenes();
    const msgEsp = '¡Claro que sí! Envíame por aquí el *segundo archivo o foto* y lo junto en tu mismo pedido *#' + pin + '*. 😊';
    historialChat[chatId].push({ role: 'Asistente', content: msgEsp });
    await enviar(chatId, msgEsp);
    return true;
  }

  if (nuevoModo) ord.modo = nuevoModo;
  if (nuevoDuplexSel) {
    ord.duplexSelectivo = nuevoDuplexSel;
    ord.dobleCara = true;
  } else if (typeof nuevoDuplex === 'boolean') {
    ord.dobleCara = nuevoDuplex;
    ord.duplexSelectivo = null;
  }
  if (nuevoTamano) {
    ord.tamano = nuevoTamano;
    if (ord.bloques) ord.bloques.forEach(b => { if (b.tipo === 'imagen') b.tamano = nuevoTamano; });
  }
  if (ord.esImagen && ord.tamano === 'credencial') ord.dobleCara = false;
  if (nuevasCopias) ord.copias = nuevasCopias;
  if (activarEscaner) ord.modoEscaner = true;
  if (decDuplex === 'duplicar') ord.modoDuplexUnaPagina = 'duplicar';

  await ensamblarPdfCompuesto(ord);

  ord.totalHojas = ord.paginas * (ord.copias || 1);
  const costoJuego = ord.modo === 'Blanco y Negro' ? ord.costoBN : ord.costoColor;
  ord.total = Number((costoJuego * (ord.copias || 1)).toFixed(2));
  ord.detalleTinta = ord.modo === 'Color' ? ord.resumenColor : ('$' + PRECIO_BN.toFixed(2) + ' c/u');
  guardarOrdenes();

  const descDuplex = ord.duplexSelectivo
    ? ('Pág ' + ord.duplexSelectivo.paginaObjetivo + ' en Dúplex con adjunto | ' + (ord.duplexSelectivo.restoNormal ? 'Resto a 1 cara' : 'Resto también Dúplex'))
    : (ord.dobleCara ? 'Por ambos lados (Dúplex)' : 'A una cara');

  const extras = [
    ord.esImagen && ord.tamano ? NOMBRES_TAMANO[ord.tamano] : null,
    ord.modoEscaner ? 'Modo Escáner' : null,
    descDuplex
  ].filter(Boolean).join(' | ');

  const msgActualizado =
    '✅ *¡Listo! Actualicé tu pedido #' + pin + '*\n' +
    '• *Trabajo:* ' + ord.etiqueta + ' (' + ord.paginas + ' cara/s × ' + ord.copias + ' copia/s = *' + ord.totalHojas + ' cara/s*)\n' +
    '• *Modo:* ' + ord.modo + ' _(' + extras + ')_\n' +
    '💰 *Total a pagar:* *$' + ord.total.toFixed(2) + ' MXN*\n' +
    '🔢 *Tu código sigue siendo:* *' + pin + '* 😊';

  historialChat[chatId].push({ role: 'Asistente', content: msgActualizado });
  await enviar(chatId, msgActualizado);

  if (config.grupoCaja) {
    await enviar(
      config.grupoCaja,
      '🔄 *PEDIDO #' + pin + ' ACTUALIZADO POR EL CLIENTE*\n' +
      '• *Trabajo:* ' + ord.etiqueta + ' (' + ord.paginas + ' cara/s × ' + ord.copias + ' copia/s)\n' +
      '• *Modo:* ' + ord.modo + ' (' + extras + ')\n' +
      '💰 *NUEVO TOTAL A COBRAR: $' + ord.total.toFixed(2) + ' MXN*\n' +
      '🖨️ _Envía *' + pin + '* para liberar la impresión._'
    );
  }
  return true;
}

// ============================================================================
// ASISTENTE INTELIGENTE GEMINI PARA EL GRUPO DE CAJA
// ============================================================================
async function consultarGeminiEnGrupoCaja(chatIdGrupo, textoPregunta) {
  await mostrarEscribiendo(chatIdGrupo);
  historialCaja.push({ role: 'Operador', content: textoPregunta });
  if (historialCaja.length > 8) historialCaja.shift();

  const okBN = await verificarImpresoraEnCUPS(config.impresoraBN);
  const okCol = await verificarImpresoraEnCUPS(config.impresoraColor);
  const { fecha, hora, fechaCorta } = obtenerFechaHoraActual();

  const listaPend = Object.values(ordenes).map(o =>
    '#' + o.pin + ' (' + o.etiqueta + ', ' + o.paginas + ' caras x ' + o.copias + ', ' + o.modo + (o.dobleCara ? ', DUPLEX' : '') + ') -> $' + o.total.toFixed(2)
  ).join(' | ') || 'Ninguno';

  const promptCaja = [
    'Eres el asistente inteligente interno del grupo "Caja impresiones" de "' + NOMBRE_NEGOCIO + '".',
    'DATOS EN VIVO (' + fecha + ', ' + hora + '):',
    '- Impresora B/N (' + config.impresoraBN + '): ' + (okBN.ok ? 'Lista en CUPS' : ('FALLA: ' + okBN.motivo)),
    '- Impresora Color (' + config.impresoraColor + '): ' + (okCol.ok ? 'Lista en CUPS' : ('FALLA: ' + okCol.motivo)),
    '- Pedidos pendientes (' + Object.keys(ordenes).length + '): ' + listaPend,
    '- Corte hoy (' + (ventasDia.fecha || fechaCorta) + '): ' + ventasDia.pedidos + ' servicios | ' + ventasDia.hojasBN + ' caras B/N | ' + ventasDia.hojasColor + ' caras Color | ' + (ventasDia.hojasEscaneadas || 0) + ' escaneadas | Total: $' + (ventasDia.totalCobrado || 0).toFixed(2) + ' MXN.',
    'HISTORIAL RECIENTE:',
    historialCaja.map(h => h.role + ': ' + h.content).join('\n'),
    'Responde breve y claro en formato de WhatsApp:'
  ].join('\n');

  const apiKey = (config.geminiApiKey || GEMINI_API_KEY_NATIVA).trim();
  const res = await llamarEndpointGemini(apiKey, promptCaja, false);
  if (res.ok && res.texto) {
    const limpio = res.texto.trim();
    historialCaja.push({ role: 'Asistente', content: limpio });
    await enviar(chatIdGrupo, '🤖 ' + limpio);
  } else {
    await enviar(chatIdGrupo, '⚠️ Gemini está ocupado (' + (res.error || 'sin conexión') + '), pero todos los comandos (`PIN`, `pendientes`, `!corte`, `!reparar`, `escanear`) están activos.');
  }
}

// ============================================================================
// REGISTRO DE VENTAS Y GRUPO DE CAJA (CUPS + DUPLEX SAMSUNG + ESCANER)
// ============================================================================
function registrarVentaEnCorte(orden) {
  const { fechaCorta } = obtenerFechaHoraActual();
  if (ventasDia.fecha !== fechaCorta) {
    ventasDia = { fecha: fechaCorta, pedidos: 0, hojasBN: 0, hojasColor: 0, hojasEscaneadas: 0, totalCobrado: 0, historialReciente: {} };
  }
  ventasDia.pedidos += 1;
  if (orden.modo === 'Color') ventasDia.hojasColor += orden.totalHojas;
  else ventasDia.hojasBN += orden.totalHojas;
  ventasDia.totalCobrado = Number((ventasDia.totalCobrado + orden.total).toFixed(2));
  if (!ventasDia.historialReciente) ventasDia.historialReciente = {};
  ventasDia.historialReciente[orden.pin] = orden;
  guardarVentas();
}

function registrarEscaneoEnCorte(numHojas, totalCobradoScan) {
  const { fechaCorta } = obtenerFechaHoraActual();
  if (ventasDia.fecha !== fechaCorta) {
    ventasDia = { fecha: fechaCorta, pedidos: 0, hojasBN: 0, hojasColor: 0, hojasEscaneadas: 0, totalCobrado: 0, historialReciente: {} };
  }
  ventasDia.pedidos += 1;
  ventasDia.hojasEscaneadas = (ventasDia.hojasEscaneadas || 0) + numHojas;
  ventasDia.totalCobrado = Number((ventasDia.totalCobrado + totalCobradoScan).toFixed(2));
  guardarVentas();
}

function verificarImpresoraEnCUPS(nombre) {
  return new Promise((resolve) => {
    exec('lpstat -p "' + nombre + '"', (err, stdout, stderr) => {
      const salida = ((stdout ? String(stdout) : '') + ' ' + (stderr ? String(stderr) : '')).trim();
      if (err || !salida) return resolve({ ok: false, motivo: 'No detectada en CUPS (apagada o desconectada)' });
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
      setTimeout(async () => resolve(await verificarImpresoraEnCUPS(nombre)), 600);
    });
  });
}

async function elegirImpresoraParaOrden(orden) {
  const esColor = (orden.modo === 'Color');
  const impresoraDestino = esColor ? config.impresoraColor : config.impresoraBN;

  if (esColor && !config.colorDisponible) {
    return {
      ok: false,
      impresora: impresoraDestino,
      mensajeError: '🛑 *IMPRESIÓN DETENIDA (#' + orden.pin + ')*\nEl pedido es a *Color*, pero `!solobn` está activo.\n• Envía `!color` para activar color o `!cambiarmodo ' + orden.pin + '` si el cliente acepta B/N.'
    };
  }

  let check = await verificarImpresoraEnCUPS(impresoraDestino);
  if (!check.ok) check = await autoRepararImpresoraCUPS(impresoraDestino);
  if (!check.ok) {
    return {
      ok: false,
      impresora: impresoraDestino,
      mensajeError: '⚠️ *NO SE PUDO IMPRIMIR #' + orden.pin + ' (' + orden.modo + ')*\n🔍 *Motivo en ' + impresoraDestino + ':* ' + check.motivo + '\n👉 Revisa que esté encendida, envía `!reparar` y vuelve a escribir *' + orden.pin + '*.'
    };
  }
  return { ok: true, impresora: impresoraDestino, mensajeError: null };
}

function construirComandoLP(impresora, orden, forzarGris) {
  const opciones = ['-d "' + impresora + '"', '-n ' + (orden.copias || 1), '-o fit-to-page'];
  if (forzarGris) opciones.push('-o ColorModel=Gray');
  if (orden.dobleCara) {
    opciones.push('-o sides=two-sided-long-edge');
    opciones.push('-o Duplex=DuplexNoTumble');
    opciones.push('-o JCLDuplex=DuplexNoTumble');
  } else {
    opciones.push('-o sides=one-sided');
    opciones.push('-o Duplex=None');
    opciones.push('-o JCLDuplex=None');
  }
  if (orden.rangoPaginas) opciones.push('-o page-ranges=' + orden.rangoPaginas);
  return 'lp ' + opciones.join(' ') + ' "' + orden.archivo + '"';
}

const TEXTO_COMANDOS_CAJA =
  '📋 *COMANDOS DEL GRUPO DE IMPRESIONES (' + NOMBRE_BOT + ')*\n\n' +
  '• *PIN (ej. `4812`)* ➔ Imprime el pedido.\n' +
  '• *`4812 duplex`* (o `!duplex 4812`) ➔ Imprime por ambos lados.\n' +
  '• `pendientes` o `lista` ➔ Pedidos en cola.\n' +
  '• `!detalle PIN` | `!aclarar PIN` | `!reimprimir PIN` | `!cambiarmodo PIN` | `!cancelar PIN`\n' +
  '• `escanear` o `escanear 5501234567` | `!cobroescaner N`\n' +
  '• `!reparar` | `!estado` | `!solobn` | `!color` | `!corte` | `!reiniciarcorte` | `!r Respuesta`';

async function ejecutarEscaneoMostrador(chatIdGrupo, textoComando) {
  const limpio = textoComando.replace(/^!?escanear\b|^!?scan\b/i, '').trim();
  const partes = limpio.split(/\s+/).filter(Boolean);
  let numTel = null, cantHojas = 1;

  for (const p of partes) {
    const soloDig = p.replace(/\D/g, '');
    if (soloDig.length >= 10) numTel = soloDig.slice(-10);
    else if (/^\d+$/.test(soloDig) && parseInt(soloDig, 10) >= 1 && parseInt(soloDig, 10) <= 500) cantHojas = parseInt(soloDig, 10);
  }

  let targetChatId = null;
  if (numTel) {
    targetChatId = '521' + numTel + '@c.us';
    try {
      const contactInfo = await client.getNumberId('52' + numTel) || await client.getNumberId(targetChatId);
      if (contactInfo && contactInfo._serialized) targetChatId = contactInfo._serialized;
    } catch (e) {}
  } else if (ultimoClienteEscaneo || ultimoClienteMostrador) {
    targetChatId = ultimoClienteEscaneo || ultimoClienteMostrador;
  } else {
    return await enviar(chatIdGrupo, '📄 Escribe el número a 10 dígitos: **`escanear 5500000000`**.');
  }

  const infoCobro = calcularCostoEscaneo(cantHojas);
  await enviar(chatIdGrupo, '⏳ *Escaneando en la Samsung M4072FD...*\n• *Cliente:* +' + targetChatId.replace('@c.us', '') + '\n💰 *Total a cobrar:* *$' + infoCobro.total.toFixed(2) + ' MXN*');

  const idScan = Date.now().toString().slice(-4);
  const rutaTiff = '/tmp/scan_' + idScan + '.tiff';
  const rutaPdfScan = path.join(RUTA_ARCHIVOS, 'Escaneo_JrSoftware_' + idScan + '.pdf');

  exec('scanimage --resolution 300 --mode Color --format=tiff > "' + rutaTiff + '"', { timeout: 50000 }, async (errScan, stdoutScan, stderrScan) => {
    if (errScan || !fs.existsSync(rutaTiff) || fs.statSync(rutaTiff).size < 1000) {
      try { if (fs.existsSync(rutaTiff)) fs.unlinkSync(rutaTiff); } catch (e) {}
      const detalleErr = ((stderrScan ? String(stderrScan) : '') + ' ' + (errScan ? errScan.message : '')).trim();
      return await enviar(chatIdGrupo, '❌ *No se pudo capturar el escaneo.*\n• Detalle: `' + (detalleErr.slice(0, 120) || 'No detectado') + '`\n💡 _Para registrar solo el cobro escribe:_ `!cobroescaner ' + infoCobro.hojas + '`');
    }

    exec('python3 -c "from PIL import Image; im = Image.open(\'' + rutaTiff + '\'); im.convert(\'RGB\').save(\'' + rutaPdfScan + '\', \'PDF\', resolution=300.0)"', { timeout: 20000 }, async (errPdf) => {
      try { if (fs.existsSync(rutaTiff)) fs.unlinkSync(rutaTiff); } catch (e) {}
      if (errPdf || !fs.existsSync(rutaPdfScan)) return await enviar(chatIdGrupo, '⚠️ Error al convertir el escaneo a PDF.');
      registrarEscaneoEnCorte(infoCobro.hojas, infoCobro.total);
      try {
        await enviarArchivoSeguro(targetChatId, rutaPdfScan, 'application/pdf', 'Escaneo_JrSoftware_' + idScan + '.pdf', '📄 *¡Aquí tienes tu documento escaneado!*\n• *Total:* $' + infoCobro.total.toFixed(2) + ' MXN\n¡Gracias por tu preferencia! 😊');
        await enviar(chatIdGrupo, '✅ *¡Escaneo enviado y sumado al corte!*\n💰 *COBRAR: $' + infoCobro.total.toFixed(2) + ' MXN*');
      } catch (eEnv) {
        await enviar(chatIdGrupo, '✅ *Escaneo guardado en `' + rutaPdfScan + '` y sumado al corte ($' + infoCobro.total.toFixed(2) + ' MXN).*');
      }
    });
  });
}

async function activarDuplexEnOrdenExistente(ord) {
  ord.dobleCara = true;
  await ensamblarPdfCompuesto(ord);
  ord.totalHojas = ord.paginas * (ord.copias || 1);
  const costoJuego = ord.modo === 'Blanco y Negro' ? ord.costoBN : ord.costoColor;
  ord.total = Number((costoJuego * (ord.copias || 1)).toFixed(2));
  guardarOrdenes();
}

async function manejarGrupoCaja(msg, texto) {
  const t = texto.trim();
  const tLow = t.toLowerCase();

  if (tLow === '!caja' || tLow === 'caja') {
    config.grupoCaja = msg.from;
    guardarConfig();
    return await enviar(msg.from, '✅ *Grupo de Caja vinculado con ' + NOMBRE_BOT + '.*\n\n' + TEXTO_COMANDOS_CAJA);
  }
  if (tLow === '!ayuda' || tLow === '!comandos' || tLow === 'ayuda' || tLow === 'comandos') {
    return await enviar(msg.from, TEXTO_COMANDOS_CAJA);
  }
  if (/^!?escanear(\b|\s)/i.test(tLow) || /^!?scan(\b|\s)/i.test(tLow)) {
    return await ejecutarEscaneoMostrador(msg.from, t);
  }
  if (tLow.startsWith('!cobroescaner ')) {
    const numH = parseInt(tLow.replace('!cobroescaner ', '').trim(), 10) || 1;
    const cobro = calcularCostoEscaneo(numH);
    registrarEscaneoEnCorte(cobro.hojas, cobro.total);
    return await enviar(msg.from, '📄 *Escaneo registrado en corte:* ' + cobro.hojas + ' hoja(s) ➔ *$' + cobro.total.toFixed(2) + ' MXN*');
  }
  if (tLow === '!reparar') {
    const cmdRep = 'cancel -a && cupsenable "' + config.impresoraBN + '" && cupsaccept "' + config.impresoraBN + '" && cupsenable "' + config.impresoraColor + '" && cupsaccept "' + config.impresoraColor + '"';
    exec(cmdRep, async () => {
      const okBN = await verificarImpresoraEnCUPS(config.impresoraBN);
      const okCol = await verificarImpresoraEnCUPS(config.impresoraColor);
      await enviar(msg.from, '🔧 *CUPS reparado:*\n• *B/N:* ' + (okBN.ok ? '🟢 Lista' : ('🔴 ' + okBN.motivo)) + '\n• *Color:* ' + (okCol.ok ? '🟢 Lista' : ('🔴 ' + okCol.motivo)));
    });
    return;
  }
  if (tLow.startsWith('!duplex ')) {
    const pinDup = tLow.replace('!duplex ', '').trim();
    if (!ordenes[pinDup]) return await enviar(msg.from, '❌ No existe el pedido *#' + pinDup + '*.');
    const ord = ordenes[pinDup];
    if (!ord.dobleCara) {
      await activarDuplexEnOrdenExistente(ord);
    } else {
      ord.dobleCara = false;
      ord.duplexSelectivo = null;
      await ensamblarPdfCompuesto(ord);
      ord.totalHojas = ord.paginas * (ord.copias || 1);
      const costoJ = ord.modo === 'Blanco y Negro' ? ord.costoBN : ord.costoColor;
      ord.total = Number((costoJ * (ord.copias || 1)).toFixed(2));
      guardarOrdenes();
    }
    return await enviar(msg.from, '🔄 *Dúplex* ' + (ord.dobleCara ? '*ACTIVADO*' : '*DESACTIVADA*') + ' en *#' + pinDup + '* (' + ord.paginas + ' cara/s ➔ *$' + ord.total.toFixed(2) + ' MXN*).');
  }
  if (tLow.startsWith('!detalle ')) {
    const pinDet = tLow.replace('!detalle ', '').trim();
    const ordDet = ordenes[pinDet] || (ventasDia.historialReciente && ventasDia.historialReciente[pinDet]);
    if (!ordDet || !fs.existsSync(ordDet.archivo)) return await enviar(msg.from, '❌ No se encontró el archivo de *#' + pinDet + '*.');
    const desglose = ordDet.detallesPorPagina || (await analizarTintaPDF(ordDet.archivo, ordDet.paginas)).detallesPorPagina;
    let msgDet = '🔎 *DESGLOSE POR CARA REAL DE #' + pinDet + '*\n';
    desglose.forEach((d, i) => {
      msgDet += '• *Cara ' + (i + 1) + ':* ' + d.pctColor + '% tinta (' + d.nivel + ') ➔ Color: $' + d.precioColor.toFixed(2) + ' | B/N: $2.00\n';
    });
    msgDet += '\n💰 *Total (' + ordDet.modo + ' × ' + ordDet.copias + ' copia/s):* *$' + ordDet.total.toFixed(2) + ' MXN*';
    return await enviar(msg.from, msgDet);
  }
  if (tLow.startsWith('!aclarar ')) {
    const pinAcl = tLow.replace('!aclarar ', '').trim();
    const ordAcl = ordenes[pinAcl];
    if (!ordAcl) return await enviar(msg.from, '❌ No existe *#' + pinAcl + '*.');
    ordAcl.modoEscaner = true;
    await ensamblarPdfCompuesto(ordAcl);
    const costoJ = ordAcl.modo === 'Blanco y Negro' ? ordAcl.costoBN : ordAcl.costoColor;
    ordAcl.total = Number((costoJ * (ordAcl.copias || 1)).toFixed(2));
    guardarOrdenes();
    return await enviar(msg.from, '✨ *Modo Escáner aplicado a #' + pinAcl + '*.\n💰 *Total:* *$' + ordAcl.total.toFixed(2) + ' MXN*');
  }
  if (tLow.startsWith('!cambiarmodo ')) {
    const pinMod = tLow.replace('!cambiarmodo ', '').trim();
    if (!ordenes[pinMod]) return await enviar(msg.from, '❌ No existe *#' + pinMod + '*.');
    const ord = ordenes[pinMod];
    ord.modo = (ord.modo === 'Color') ? 'Blanco y Negro' : 'Color';
    const costoJ = ord.modo === 'Blanco y Negro' ? (ord.costoBN || ord.paginas * PRECIO_BN) : (ord.costoColor || ord.paginas * PRECIO_COLOR_MED);
    ord.total = Number((costoJ * (ord.copias || 1)).toFixed(2));
    guardarOrdenes();
    return await enviar(msg.from, '🔄 Pedido *#' + pinMod + '* cambiado a *' + ord.modo + '* (*$' + ord.total.toFixed(2) + ' MXN*).');
  }
  if (tLow.startsWith('!r ')) {
    const resp = t.substring(3).trim();
    if (!ultimoClienteMostrador) return await enviar(msg.from, '⚠️ No hay consulta reciente de mostrador.');
    await enviar(ultimoClienteMostrador, '💬 *Respuesta de mostrador:* ' + resp);
    return await enviar(msg.from, '✅ Respuesta enviada al cliente.');
  }
  if (tLow === '!testia' || tLow === '!estado') {
    const r = await probarConexionGemini();
    const okBN = await verificarImpresoraEnCUPS(config.impresoraBN);
    const okCol = await verificarImpresoraEnCUPS(config.impresoraColor);
    return await enviar(
      msg.from,
      '📊 *ESTADO DEL SISTEMA (' + NOMBRE_BOT + ')*\n' +
      '• *Gemini AI:* ' + (r.ok ? ('✅ Conectado (' + r.modelo + ')') : ('⚠️ Error (' + r.error + ')')) + '\n' +
      '• *Impresora B/N (' + config.impresoraBN + '):* ' + (okBN.ok ? '🟢 Lista en CUPS (Dúplex Auto)' : ('🔴 ' + okBN.motivo)) + '\n' +
      '• *Impresora Color (' + config.impresoraColor + '):* ' + (okCol.ok ? '🟢 Lista en CUPS' : ('🔴 ' + okCol.motivo)) + '\n' +
      '• *Pedidos en cola:* ' + Object.keys(ordenes).length
    );
  }
  if (tLow === '!corte' || tLow === '!ventas' || tLow === 'corte') {
    const { fechaCorta } = obtenerFechaHoraActual();
    if (ventasDia.fecha !== fechaCorta) {
      ventasDia = { fecha: fechaCorta, pedidos: 0, hojasBN: 0, hojasColor: 0, hojasEscaneadas: 0, totalCobrado: 0, historialReciente: {} };
      guardarVentas();
    }
    return await enviar(
      msg.from,
      '💰 *CORTE DE CAJA DEL DÍA (' + ventasDia.fecha + ')*\n' +
      '• *Servicios realizados:* ' + ventasDia.pedidos + '\n' +
      '• *Caras impresas B/N:* ' + ventasDia.hojasBN + '\n' +
      '• *Caras impresas Color:* ' + ventasDia.hojasColor + '\n' +
      '• *Hojas escaneadas:* ' + (ventasDia.hojasEscaneadas || 0) + '\n' +
      '• *Total cobrado hoy:* *$' + ventasDia.totalCobrado.toFixed(2) + ' MXN*'
    );
  }
  if (tLow === '!reiniciarcorte') {
    const { fechaCorta } = obtenerFechaHoraActual();
    ventasDia = { fecha: fechaCorta, pedidos: 0, hojasBN: 0, hojasColor: 0, hojasEscaneadas: 0, totalCobrado: 0, historialReciente: {} };
    guardarVentas();
    return await enviar(msg.from, '🔄 Contador de ventas reiniciado a *$0.00 MXN*.');
  }
  if (tLow.startsWith('!cancelar ')) {
    const pinBorrar = tLow.replace('!cancelar ', '').trim();
    if (!ordenes[pinBorrar]) return await enviar(msg.from, '❌ No existe *#' + pinBorrar + '*.');
    const ordB = ordenes[pinBorrar];
    delete ordenes[pinBorrar];
    guardarOrdenes();
    const setBorrar = new Set();
    recolectarArchivosDeObjeto(ordB, setBorrar);
    setBorrar.forEach(f => { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {} });
    return await enviar(msg.from, '🗑️ Pedido *#' + pinBorrar + '* eliminado.');
  }
  if (tLow.startsWith('!reimprimir ')) {
    const pinRe = tLow.replace('!reimprimir ', '').trim();
    const ordRe = (ventasDia.historialReciente && ventasDia.historialReciente[pinRe]) || ordenes[pinRe];
    if (!ordRe || !fs.existsSync(ordRe.archivo)) return await enviar(msg.from, '❌ El archivo de *#' + pinRe + '* ya no está en caché.');
    const sel = await elegirImpresoraParaOrden(ordRe);
    if (!sel.ok) return await enviar(msg.from, sel.mensajeError);
    const cmd = construirComandoLP(sel.impresora, ordRe, ordRe.modo === 'Blanco y Negro');
    await enviar(msg.from, '🔁 *Reimprimiendo #' + pinRe + '* en *' + sel.impresora + '*...');
    exec(cmd);
    return;
  }
  if (tLow === '!solobn') {
    config.colorDisponible = false; guardarConfig();
    return await enviar(msg.from, '⚪ Modo *Solo Blanco y Negro* activado.');
  }
  if (tLow === '!color') {
    config.colorDisponible = true; guardarConfig();
    return await enviar(msg.from, '🎨 Modo *Color* activado.');
  }
  if (tLow.startsWith('!impresoracolor ')) {
    config.impresoraColor = t.substring('!impresoracolor '.length).trim();
    guardarConfig();
    return await enviar(msg.from, '🖨️🎨 Impresora Color: *' + config.impresoraColor + '*');
  }
  if (tLow === 'pendientes' || tLow === 'lista') {
    const codigos = Object.keys(ordenes);
    if (!codigos.length) return await enviar(msg.from, '📭 No hay pedidos pendientes.');
    let r = '📋 *PEDIDOS PENDIENTES (' + codigos.length + '):*\n';
    for (const pin of codigos) {
      const o = ordenes[pin];
      const extras = [o.tamano ? NOMBRES_TAMANO[o.tamano] : null, o.duplexSelectivo ? ('Dúplex Pág ' + o.duplexSelectivo.paginaObjetivo) : (o.dobleCara ? 'Doble cara' : null)].filter(Boolean).join(', ');
      r += '• *#' + pin + '*: ' + o.etiqueta + ' (' + o.paginas + ' cara/s × ' + o.copias + ', ' + o.modo + (extras ? (' | ' + extras) : '') + ') ➔ *$' + o.total.toFixed(2) + '*\n';
    }
    return await enviar(msg.from, r);
  }

  const matchPin = tLow.match(/^(\d{4})(?:\s+(duplex|dúplex|ambos\s+lados|doble\s+cara))?$/);
  if (matchPin) {
    const pin = matchPin[1];
    const pidioDuplexEnCaja = !!matchPin[2];
    if (!config.grupoCaja) { config.grupoCaja = msg.from; guardarConfig(); }
    if (!ordenes[pin]) return await enviar(msg.from, '❌ El código *' + pin + '* no existe o ya fue impreso.');

    const orden = ordenes[pin];
    if (pidioDuplexEnCaja || orden.dobleCara) {
      await activarDuplexEnOrdenExistente(orden);
    }

    const sel = await elegirImpresoraParaOrden(orden);
    if (!sel.ok) return await enviar(msg.from, sel.mensajeError);

    const cmd = construirComandoLP(sel.impresora, orden, orden.modo === 'Blanco y Negro');
    const tamStr = orden.tamano ? (' | ' + NOMBRES_TAMANO[orden.tamano]) : '';
    const dupStr = orden.duplexSelectivo
      ? (' | *Dúplex Selectivo Pág ' + orden.duplexSelectivo.paginaObjetivo + '*')
      : (orden.dobleCara ? ' | *Doble cara (Dúplex)*' : '');

    await enviar(
      msg.from,
      '🖨️ *Imprimiendo pedido #' + pin + ' en ' + sel.impresora + '...*\n' +
      '• *Archivo:* ' + orden.etiqueta + ' (' + orden.paginas + ' cara/s × ' + orden.copias + ' copia/s)\n' +
      '• *Modo:* ' + orden.modo + tamStr + dupStr + '\n' +
      '• *Total cobrado:* *$' + orden.total.toFixed(2) + ' MXN*'
    );

    exec(cmd, async (err) => {
      if (err) {
        return await enviar(msg.from, '⚠️ *Error con ' + sel.impresora + ' en #' + pin + '.*\nVerifica que esté encendida, envía `!reparar` y vuelve a escribir *' + pin + '*.');
      }
      if (orden.cliente) {
        try { await enviar(orden.cliente, '🖨️ *¡Tu pedido #' + pin + ' ya se está imprimiendo!* Pasa al mostrador por tus hojas. ¡Muchas gracias por tu compra! 😊'); } catch (e) {}
      }
      registrarVentaEnCorte(orden);
      const setArchivos = new Set();
      recolectarArchivosDeObjeto(orden, setArchivos);
      setArchivos.delete(orden.archivo);
      delete ordenes[pin];
      guardarOrdenes();
      setTimeout(() => {
        try {
          if (fs.existsSync(orden.archivo)) fs.unlinkSync(orden.archivo);
          setArchivos.forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });
          if (ventasDia.historialReciente && ventasDia.historialReciente[pin]) {
            delete ventasDia.historialReciente[pin];
            guardarVentas();
          }
        } catch (e) {}
      }, 20 * 60 * 1000);
    });
    return;
  }

  if (t.length > 2 && !/^(ok|okay|va|sale|gracias|si|sí|no|listo|ya)$/i.test(tLow)) {
    await consultarGeminiEnGrupoCaja(msg.from, t);
  }
}

// ============================================================================
// PROCESADOR UNIFICADO DE LOTES MULTIFORMATO (EJECUTADO EN COLA POR CHAT)
// ============================================================================
function dispararProcesamientoLote(chatId, turnoAsignado) {
  ejecutarEnColaDeChat(chatId, async () => {
    await procesarLoteUniversal(chatId, turnoAsignado);
  });
}

async function procesarLoteUniversal(chatId, miTurno) {
  try {
    const lote = colaUniversal[chatId];
    if (!lote || !lote.items.length) return;
    const items = lote.items.slice();
    const textoAcumulado = (lote.texto || '').trim();
    delete colaUniversal[chatId];

    if (detectarIntencionCancelar(textoAcumulado)) {
      await cancelarTodoDelCliente(chatId, false);
    }

    await mostrarEscribiendo(chatId);

    const nuevosBloques = [];
    let fotosSueltas = [];
    let tamanoExplicito = detectarTamanoImagen(textoAcumulado);
    const modoEscanerInicial = /\b(escaner|esc[aá]ner|aclarar|limpiar fondo|blanquear)\b/i.test(textoAcumulado);
    let resultadoVisionIne = { esINE: false, lados: [], mapaRecortes: {} };

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const media = await descargarArchivoSeguro(it.msg);
      if (!media || !media.data) continue;

      const infoTipo = detectarTipoArchivo(media.mimetype, media.filename || it.rawFile);
      if (!infoTipo) continue;

      if (infoTipo.categoria === 'imagen') {
        const rutaImg = path.join(RUTA_ARCHIVOS, 'img_' + Date.now() + '_' + i + '.jpg');
        fs.writeFileSync(rutaImg, Buffer.from(media.data, 'base64'));
        fotosSueltas.push(rutaImg);
      } else {
        const idTemp = Date.now().toString().slice(-6) + '_' + i;
        const rutaOrig = path.join(RUTA_ARCHIVOS, 'orig_' + idTemp + infoTipo.ext);
        fs.writeFileSync(rutaOrig, Buffer.from(media.data, 'base64'));

        let rutaPdfDoc = rutaOrig;
        if (infoTipo.categoria === 'office') {
          await enviar(chatId, '⏳ _Recibiendo tu ' + infoTipo.etiqueta + ' y preparando páginas..._');
          const conv = await convertirOfficeAPdf(rutaOrig, RUTA_ARCHIVOS);
          try { if (fs.existsSync(rutaOrig)) fs.unlinkSync(rutaOrig); } catch (e) {}
          if (!conv || !fs.existsSync(conv)) continue;
          rutaPdfDoc = path.join(RUTA_ARCHIVOS, 'doc_' + idTemp + '.pdf');
          fs.renameSync(conv, rutaPdfDoc);
        }

        const tintaDoc = await analizarTintaPDF(rutaPdfDoc, 1);
        nuevosBloques.push({
          tipo: 'documento',
          etiqueta: infoTipo.etiqueta,
          nombreOriginal: media.filename || it.rawFile || '',
          rutaPdf: rutaPdfDoc,
          paginas: tintaDoc.paginas
        });
      }
    }

    if (colaUniversal[chatId] && colaUniversal[chatId].items && colaUniversal[chatId].items.length > 0 && fotosSueltas.length > 0 && nuevosBloques.length === 0) {
      colaUniversal[chatId].fotosPrevias = (colaUniversal[chatId].fotosPrevias || []).concat(fotosSueltas);
      return;
    }
    if (lote.fotosPrevias && lote.fotosPrevias.length > 0) {
      fotosSueltas = lote.fotosPrevias.concat(fotosSueltas);
    }

    if (fotosSueltas.length > 0 && nuevosBloques.length === 0) {
      resultadoVisionIne = await analizarImagenesIneConGemini(fotosSueltas, textoAcumulado);
      if (resultadoVisionIne.esINE) {
        fotosSueltas = ordenarFrenteYReversoIne(fotosSueltas, resultadoVisionIne.mapaRecortes);
        if (!tamanoExplicito) {
          tamanoExplicito = 'credencial';
        }
      }
    }

    if (fotosSueltas.length > 0) {
      const idImg = Date.now().toString().slice(-6);
      const rutaPdfImg = path.join(RUTA_ARCHIVOS, 'imgblock_' + idImg + '.pdf');
      const okImg = await convertirImagenesAPdfSimple(
        fotosSueltas,
        rutaPdfImg,
        tamanoExplicito || 'completa',
        modoEscanerInicial,
        false,
        false,
        resultadoVisionIne.mapaRecortes
      );
      if (okImg && fs.existsSync(rutaPdfImg)) {
        const tintaImg = await analizarTintaPDF(rutaPdfImg, 1);
        nuevosBloques.push({
          tipo: 'imagen',
          etiqueta: resultadoVisionIne.esINE
            ? (fotosSueltas.length >= 2 ? 'credencial INE (frente y reverso)' : 'credencial INE')
            : (fotosSueltas.length > 1 ? (fotosSueltas.length + ' imágenes') : 'imagen'),
          rutasOriginales: fotosSueltas,
          recortesIne: resultadoVisionIne.mapaRecortes || {},
          rutaPdf: rutaPdfImg,
          tamano: tamanoExplicito || null,
          esIneDetectada: !!resultadoVisionIne.esINE,
          modoEscaner: modoEscanerInicial,
          paginas: tintaImg.paginas
        });
      }
    }

    if (nuevosBloques.length === 0) {
      await enviar(chatId, '⚠️ No pude procesar tu archivo. ¿Me lo podrías enviar de nuevo en formato PDF, Word, Excel o Imagen?');
      return;
    }

    const pideAparte = /\b(aparte|separado|otro pedido|diferente|nuevo pedido|de cero)\b/i.test(textoAcumulado);
    const pinPend = obtenerUltimoPinPendienteCliente(chatId);

    // 1. SI EL CLIENTE YA TENIA UN #PIN PENDIENTE Y PIDIO AGREGAR/JUNTAR OTRO ARCHIVO:
    if (!sesiones[chatId] && pinPend && ordenes[pinPend] && !pideAparte) {
      const ord = ordenes[pinPend];
      const pidioUnirEnTexto = /\b(juntar|juntalo|j[uú]ntalo|unir|unelo|[uú]nelo|agregar|agrega|mismo pedido|atras|atr[aá]s|reverso|duplex|d[uú]plex|ambos lados|doble cara|p[aá]gina|ine|credencial)\b/i.test(textoAcumulado);

      if (ord.esperandoSegundoArchivo || pidioUnirEnTexto) {
        if (!ord.bloques || !ord.bloques.length) {
          const rutaBaseCopia = ord.archivo + '_base0.pdf';
          const origenBase = (ord.archivoOriginalUnaCara && fs.existsSync(ord.archivoOriginalUnaCara)) ? ord.archivoOriginalUnaCara : ord.archivo;
          fs.copyFileSync(origenBase, rutaBaseCopia);
          ord.bloques = [{
            tipo: ord.esImagen ? 'imagen' : 'documento',
            etiqueta: ord.etiqueta,
            rutasOriginales: ord.rutasOriginales || null,
            recortesIne: ord.recortesIne || {},
            rutaPdf: rutaBaseCopia,
            tamano: ord.tamano || 'completa',
            modoEscaner: !!ord.modoEscaner,
            paginas: ord.paginas
          }];
        }

        if (ord.bloques.length === 1 && ord.bloques[0].tipo === 'imagen' && nuevosBloques.length === 1 && nuevosBloques[0].tipo === 'imagen' && (ord.tamano === 'credencial' || tamanoExplicito === 'credencial' || resultadoVisionIne.esINE)) {
          let combinadas = (ord.bloques[0].rutasOriginales || []).concat(nuevosBloques[0].rutasOriginales || []);
          const mapaCombinado = Object.assign({}, ord.recortesIne || {}, ord.bloques[0].recortesIne || {}, resultadoVisionIne.mapaRecortes || {});
          combinadas = ordenarFrenteYReversoIne(combinadas, mapaCombinado);
          ord.bloques[0].rutasOriginales = combinadas;
          ord.bloques[0].recortesIne = mapaCombinado;
          ord.recortesIne = mapaCombinado;
          ord.bloques[0].tamano = 'credencial';
          ord.tamano = 'credencial';
          ord.dobleCara = false;
          ord.etiqueta = 'credencial INE (frente y reverso)';
        } else {
          ord.bloques.push(...nuevosBloques);
          ord.etiqueta = ord.bloques.map(b => b.etiqueta).join(' + ');
        }

        ord.esperandoSegundoArchivo = false;
        const dupSel = detectarDuplexSelectivo(textoAcumulado);
        const dupGen = detectarDuplex(textoAcumulado, ord.tamano === 'credencial');
        if (dupSel) {
          ord.duplexSelectivo = dupSel;
          ord.dobleCara = true;
        } else if (typeof dupGen === 'boolean') {
          ord.dobleCara = dupGen;
          if (!dupGen) ord.duplexSelectivo = null;
        }
        const mNuevo = detectarModoImpresion(textoAcumulado, true);
        if (mNuevo) ord.modo = mNuevo;

        await ensamblarPdfCompuesto(ord);
        ord.totalHojas = ord.paginas * (ord.copias || 1);
        const costoJ = ord.modo === 'Blanco y Negro' ? ord.costoBN : ord.costoColor;
        ord.total = Number((costoJ * (ord.copias || 1)).toFixed(2));
        ord.detalleTinta = ord.modo === 'Color' ? ord.resumenColor : ('$' + PRECIO_BN.toFixed(2) + ' c/u');
        guardarOrdenes();

        const descDup = ord.duplexSelectivo
          ? ('Dúplex en pág ' + ord.duplexSelectivo.paginaObjetivo + ' con adjunto (' + (ord.duplexSelectivo.restoNormal ? 'resto a 1 cara' : 'resto en dúplex') + ')')
          : (ord.dobleCara ? 'Por ambos lados (Dúplex)' : 'A una cara');

        await enviar(
          chatId,
          '📎 *¡Uní tu nuevo archivo a tu mismo pedido #' + pinPend + '!*\n' +
          '• *Archivos unidos:* ' + ord.etiqueta + ' (*' + ord.paginas + ' cara/s* en total)\n' +
          '• *Modo:* ' + ord.modo + ' _(' + descDup + ')_\n' +
          '💰 *Total actualizado:* *$' + ord.total.toFixed(2) + ' MXN*\n' +
          '🔢 *Tu código sigue siendo:* *' + pinPend + '*\n' +
          '_(Si prefieres no juntarlos escribe *"quita el último"*, o para cancelar todo escribe *"cancelar"*)_ 😊'
        );
        if (config.grupoCaja) {
          await enviar(
            config.grupoCaja,
            '📎 *ARCHIVO ADICIONAL UNIDO AL PEDIDO #' + pinPend + '*\n' +
            '• *Trabajo:* ' + ord.etiqueta + ' (' + ord.paginas + ' cara/s ➔ ' + descDup + ')\n' +
            '💰 *NUEVO TOTAL A COBRAR: $' + ord.total.toFixed(2) + ' MXN*'
          );
        }
        return;
      }
    }

    // 2. SI YA HABIA UNA SESION ABIERTA EN CURSO (ej. envio la 1ra foto de la INE y ahora envia la 2da foto de atras):
    if (sesiones[chatId] && !pideAparte) {
      const ses = sesiones[chatId];
      if (ses.bloques.length === 1 && ses.bloques[0].tipo === 'imagen' && nuevosBloques.length === 1 && nuevosBloques[0].tipo === 'imagen') {
        let combinadas = (ses.bloques[0].rutasOriginales || []).concat(nuevosBloques[0].rutasOriginales || []);
        const mapaCombinado = Object.assign({}, ses.recortesIne || {}, ses.bloques[0].recortesIne || {}, resultadoVisionIne.mapaRecortes || {});

        // Si alguna foto aun no tenia coordenadas en mapaCombinado, analizar el par completo
        const faltaAnalizarAlguna = combinadas.some(r => !mapaCombinado[path.basename(r)] || !mapaCombinado[path.basename(r)].caja);
        if (faltaAnalizarAlguna) {
          const checkPar = await analizarImagenesIneConGemini(combinadas, textoAcumulado || (ses.esIneDetectada ? 'ine' : ''));
          Object.assign(mapaCombinado, checkPar.mapaRecortes || {});
          if (checkPar.esINE) ses.esIneDetectada = true;
        }

        if (ses.esIneDetectada || resultadoVisionIne.esINE) {
          combinadas = ordenarFrenteYReversoIne(combinadas, mapaCombinado);
          ses.esIneDetectada = true;
          if (!ses.tamano) {
            ses.tamano = 'credencial';
            ses.tamanoConfirmadoPorCliente = true;
          }
          if (ses.tamano === 'credencial') {
            ses.dobleCara = false;
            ses.bloques[0].tamano = 'credencial';
          }
        }
        ses.recortesIne = mapaCombinado;
        ses.bloques[0].recortesIne = mapaCombinado;
        ses.bloques[0].rutasOriginales = combinadas;
        ses.rutasOriginales = combinadas;
        ses.esImagen = true;
        ses.etiqueta = ses.esIneDetectada
          ? (combinadas.length >= 2 ? 'credencial INE (frente y reverso)' : 'credencial INE')
          : (combinadas.length + ' imágenes');
      } else {
        ses.bloques.push(...nuevosBloques);
        ses.esImagen = ses.bloques.every(b => b.tipo === 'imagen') && ses.bloques.length === 1;
        ses.etiqueta = ses.bloques.map(b => b.etiqueta).join(' + ');
      }

      ses.esperandoMasArchivos = detectarEsperaMasArchivos(textoAcumulado);
      const dupSel = detectarDuplexSelectivo(textoAcumulado);
      const dupGen = detectarDuplex(textoAcumulado, ses.tamano === 'credencial');
      if (dupSel) {
        ses.duplexSelectivo = dupSel;
        ses.dobleCara = true;
      } else if (typeof dupGen === 'boolean') {
        ses.dobleCara = dupGen;
      }
      if (tamanoExplicito) {
        ses.tamano = tamanoExplicito;
        ses.tamanoConfirmadoPorCliente = true;
      }
      const mNuevo = detectarModoImpresion(textoAcumulado, !!ses.modo);
      if (mNuevo) ses.modo = mNuevo;

      if (!ses.esImagen) {
        ses.confirmadoAlgoMas = false;
        ses.yaPreguntoAlgoMas = false;
      }

      await ensamblarPdfCompuesto(ses);

      if (ses.esImagen && ses.tamano && ses.tamanoConfirmadoPorCliente && ses.modo && !faltaSegundaFotoDeIne(ses) && !ses.esperandoMasArchivos && !faltaDecisionDuplexEnUnaPagina(ses)) {
        await finalizarOrden(chatId, ses);
        return;
      }

      const resIAUnido = await consultarIA(chatId, textoAcumulado || ('Acabo de enviar ' + ses.etiqueta), ses, false);
      if (miTurno !== obtenerTurnoChat(chatId)) return;

      if (resIAUnido.listo && ses.modo && !ses.esperandoMasArchivos && !faltaDecisionDuplexEnUnaPagina(ses) && !faltaSegundaFotoDeIne(ses)) {
        await finalizarOrden(chatId, ses);
        return;
      }
      await enviar(chatId, resIAUnido.respuesta);
      return;
    }

    // 3. CREAR NUEVA SESION CON EL/LOS ARCHIVOS RECIBIDOS
    const idFinal = Date.now().toString().slice(-6);
    const rutaPdfCompuesto = path.join(RUTA_ARCHIVOS, 'comp_' + idFinal + '.pdf');
    const soloImagenes = nuevosBloques.every(b => b.tipo === 'imagen') && nuevosBloques.length === 1;
    const esIneDetectada = !!(soloImagenes && resultadoVisionIne.esINE);
    const tamanoInicial = tamanoExplicito || (esIneDetectada ? 'credencial' : null);
    const esCredInicial = (tamanoInicial === 'credencial');
    const dupSelInicial = detectarDuplexSelectivo(textoAcumulado);
    const dupInicial = esCredInicial ? false : (dupSelInicial ? true : detectarDuplex(textoAcumulado, false));
    const decDupInicial = detectarDecisionDuplexOIne(textoAcumulado);
    const opc = detectarCopiasYRangoOpcional(textoAcumulado);
    const esperandoMas = detectarEsperaMasArchivos(textoAcumulado) || (decDupInicial === 'otra');
    const pidioCerrarYa = /\b(solo eso|solamente eso|ser[ií]a todo|es todo|nada m[aá]s|dame el pin|genera el c[oó]digo)\b/i.test(textoAcumulado);

    const nuevaSesion = {
      esImagen: soloImagenes,
      esIneDetectada,
      recortesIne: resultadoVisionIne.mapaRecortes || {},
      clienteAceptoUnSoloLadoIne: false,
      bloques: nuevosBloques,
      ultimoNombreArchivo: nuevosBloques[0].nombreOriginal || null,
      rutasOriginales: soloImagenes ? nuevosBloques[0].rutasOriginales : null,
      archivo: rutaPdfCompuesto,
      archivoOriginalUnaCara: null,
      tamano: tamanoInicial,
      tamanoConfirmadoPorCliente: !!tamanoInicial,
      modoEscaner: modoEscanerInicial,
      modoDuplexUnaPagina: decDupInicial,
      duplexSelectivo: dupSelInicial,
      esperandoMasArchivos: esperandoMas,
      confirmadoAlgoMas: pidioCerrarYa,
      yaPreguntoAlgoMas: false,
      esTotalmenteBN: false,
      paginas: 1,
      paginasTotalesArchivo: 1,
      detallesPorPagina: [],
      etiqueta: nuevosBloques.map(b => b.etiqueta).join(' + '),
      costoBN: PRECIO_BN,
      costoColor: PRECIO_COLOR_MED,
      resumenColor: '',
      rangoPaginas: null,
      dobleCara: !!dupInicial,
      modo: detectarModoImpresion(textoAcumulado, false),
      copias: opc.copias || 1
    };

    await ensamblarPdfCompuesto(nuevaSesion);
    if (!nuevaSesion.modo && nuevaSesion.esTotalmenteBN) {
      nuevaSesion.modo = 'Blanco y Negro';
    }
    if (opc.rango) aplicarRangoPaginasASesion(nuevaSesion, opc.rango);

    sesiones[chatId] = nuevaSesion;

    const resIA = await consultarIA(
      chatId,
      textoAcumulado || ('Acabo de enviar ' + nuevaSesion.etiqueta),
      nuevaSesion,
      true
    );

    if (miTurno !== obtenerTurnoChat(chatId)) return;

    if (resIA.listo && nuevaSesion.modo && !nuevaSesion.esperandoMasArchivos && !faltaDecisionDuplexEnUnaPagina(nuevaSesion) && !faltaSegundaFotoDeIne(nuevaSesion)) {
      if (nuevaSesion.esImagen && (!nuevaSesion.tamano || !nuevaSesion.tamanoConfirmadoPorCliente)) {
        await enviar(chatId, resIA.respuesta);
        return;
      }
      await finalizarOrden(chatId, nuevaSesion);
      return;
    }

    await enviar(chatId, resIA.respuesta);
  } catch (err) {
    console.error('Error en procesarLoteUniversal:', err.message);
    try { await enviar(chatId, '⚠️ Ocurrió un detalle procesando tu archivo. ¿Me lo podrías enviar de nuevo?'); } catch (e) {}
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
      modelosObsoletos.clear();
      guardarConfig();
      const prueba = await probarConexionGemini();
      if (prueba.ok) await enviar(msg.from, '✅ *¡API Key actualizada y conectada!* (Modelo: *' + prueba.modelo + '*).');
      else await enviar(msg.from, '⚠️ Error con esa clave: `' + prueba.error + '`.');
      return;
    }

    if (msg.from.endsWith('@g.us')) {
      await manejarGrupoCaja(msg, texto);
      return;
    }

    if (msg.fromMe && msg.to !== msg.from) return;

    const chatId = msg.from;
    const tLow = texto.toLowerCase();

    if (!msg.hasMedia && detectarIntencionCancelar(texto)) {
      await cancelarTodoDelCliente(chatId, true);
      return;
    }

    if (msg.hasMedia) {
      const nuevoTurnoMedia = avanzarTurnoChat(chatId);
      await mostrarEscribiendo(chatId);
      const rawFile = (msg._data && msg._data.filename) || msg.filename || '';
      if (!colaUniversal[chatId]) {
        colaUniversal[chatId] = { items: [], fotosPrevias: [], texto: '', timer: null };
      }
      colaUniversal[chatId].items.push({ msg, rawFile });
      if (texto) colaUniversal[chatId].texto += ' ' + texto;

      if (colaUniversal[chatId].timer) clearTimeout(colaUniversal[chatId].timer);
      colaUniversal[chatId].timer = setTimeout(() => dispararProcesamientoLote(chatId, nuevoTurnoMedia), 2400);
      return;
    }

    if (texto.length > 0) {
      if (colaUniversal[chatId]) {
        colaUniversal[chatId].texto += ' ' + texto;
        return;
      }

      const miTurnoTexto = avanzarTurnoChat(chatId);
      ejecutarEnColaDeChat(chatId, async () => {
        if (miTurnoTexto !== obtenerTurnoChat(chatId)) return;

        if (!sesiones[chatId] && /\b(escanear|escaneo|escaneada|escaneadas|digitalizar)\b/i.test(tLow) && !/(cuanto|cuánto|precio|costo|cobran|aclarar|modo)/i.test(tLow)) {
          ultimoClienteEscaneo = chatId;
          ultimoClienteMostrador = chatId;
          await enviar(chatId, '📄 *¡Claro que sí!* Pasa tus hojas al mostrador para escanearlas ($5.00 por hoja de 1 a 20 hojas, y $4.00 a partir de 21 hojas) y te enviaremos tu PDF por aquí. 😊');
          if (config.grupoCaja) {
            await enviar(config.grupoCaja, '📄 *SOLICITUD DE ESCANEO EN MOSTRADOR*\n• *Cliente:* +' + chatId.replace('@c.us', '') + '\n👉 Pon la hoja en la Samsung y escribe aquí:\n`escanear`');
          }
          return;
        }

        if (!sesiones[chatId] && detectarConsultaProductoAjeno(texto)) {
          ultimoClienteMostrador = chatId;
          await enviar(chatId, 'Este número es exclusivo para recibir archivos de impresión automática 😊, pero ya le pasé tu pregunta al encargado en mostrador para que te confirme enseguida.');
          if (config.grupoCaja) {
            await enviar(config.grupoCaja, '🙋‍♂️ *CONSULTA EN MOSTRADOR*\n• *Cliente:* +' + chatId.replace('@c.us', '') + '\n• *Preguntó:* "' + texto + '"\n👉 Para responderle escribe:\n`!r Tu respuesta aquí`');
          }
          return;
        }

        if (!sesiones[chatId] && !obtenerUltimoPinPendienteCliente(chatId) && detectarEsperaMasArchivos(texto)) {
          await enviar(chatId, '¡Claro que sí! Envíame tus archivos o imágenes por aquí y te espero para juntarlos todos en un solo pedido como tú me indiques. 😊');
          return;
        }

        const pinPendiente = obtenerUltimoPinPendienteCliente(chatId);
        if (!sesiones[chatId] && pinPendiente) {
          const atendido = await modificarOrdenExistenteConIA(chatId, texto, pinPendiente);
          if (atendido) return;
        }

        const sesion = sesiones[chatId] || null;
        const resIA = await consultarIA(chatId, texto, sesion, false);

        if (miTurnoTexto !== obtenerTurnoChat(chatId)) return;

        if (sesion && sesion === sesiones[chatId] && sesion.archivo && fs.existsSync(sesion.archivo)) {
          const esSoloImg = (sesion.esImagen && (!sesion.bloques || sesion.bloques.length === 1));
          if (resIA.listo && sesion.modo && !sesion.esperandoMasArchivos && !faltaDecisionDuplexEnUnaPagina(sesion) && !faltaSegundaFotoDeIne(sesion) && (!esSoloImg || (sesion.tamano && sesion.tamanoConfirmadoPorCliente))) {
            await finalizarOrden(chatId, sesion);
            return;
          }
        }

        await enviar(chatId, resIA.respuesta);
      });
    }
  } catch (err) {
    console.error('Error en procesarMensaje:', err);
  }
}

async function finalizarOrden(chatId, sesion) {
  if (!sesion || !sesion.archivo || !fs.existsSync(sesion.archivo)) {
    return;
  }

  avanzarTurnoChat(chatId);

  if (sesion.esImagen && sesion.tamano === 'credencial') sesion.dobleCara = false;
  await ensamblarPdfCompuesto(sesion);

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
    timestampCreacion: Date.now(),
    ultimoNombreArchivo: sesion.ultimoNombreArchivo || null,
    archivo: rutaFinal,
    archivoOriginalUnaCara: sesion.archivoOriginalUnaCara || null,
    bloques: sesion.bloques || null,
    duplexSelectivo: sesion.duplexSelectivo || null,
    esImagen: !!sesion.esImagen,
    esIneDetectada: !!sesion.esIneDetectada,
    recortesIne: sesion.recortesIne || {},
    rutasOriginales: sesion.rutasOriginales || null,
    modoEscaner: !!sesion.modoEscaner,
    etiqueta: sesion.etiqueta,
    tamano: sesion.esImagen ? (sesion.tamano || 'completa') : null,
    paginas: sesion.paginas,
    detallesPorPagina: sesion.detallesPorPagina || null,
    costoBN: sesion.costoBN,
    costoColor: sesion.costoColor,
    resumenColor: sesion.resumenColor,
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

  const descDup = sesion.duplexSelectivo
    ? ('Pág ' + sesion.duplexSelectivo.paginaObjetivo + ' en Dúplex con adjunto | ' + (sesion.duplexSelectivo.restoNormal ? 'Resto a 1 cara' : 'Resto Dúplex'))
    : (sesion.dobleCara ? 'Por ambos lados (Dúplex)' : null);

  const infoExtra = [
    sesion.esImagen && sesion.tamano ? NOMBRES_TAMANO[sesion.tamano] : null,
    sesion.modoEscaner ? 'Modo Escáner' : null,
    sesion.rangoPaginas ? ('Págs: ' + sesion.rangoPaginas) : null,
    descDup
  ].filter(Boolean).join(' | ');

  const msgCliente =
    '✅ *¡Listo! Tu pedido quedó registrado*\n' +
    '• *Archivo:* ' + sesion.etiqueta + ' (' + sesion.paginas + ' cara/s × ' + copias + ' copia/s = *' + totalHojas + ' cara/s*)\n' +
    '• *Modo:* ' + modo + (infoExtra ? (' _(' + infoExtra + ')_') : '') + '\n' +
    '💰 *Total a pagar:* *$' + totalPrecio.toFixed(2) + ' MXN*\n\n' +
    '🔢 *TU CÓDIGO DE IMPRESIÓN:* *' + pin + '*\n' +
    '_(Menciónalo en caja al pagar. Si deseas agregar otro archivo, cambiar algo o cancelar, solo dímelo por aquí)_ 😊';

  await enviar(chatId, msgCliente);

  if (config.grupoCaja) {
    try {
      await enviar(
        config.grupoCaja,
        '🔔 *NUEVO PEDIDO EN CAJA #' + pin + '*\n\n' +
        '📄 *Trabajo:* ' + sesion.etiqueta + ' (' + sesion.paginas + ' cara/s × ' + copias + ' copia/s = *' + totalHojas + ' cara/s*)\n' +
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
