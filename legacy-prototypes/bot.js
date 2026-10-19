# Let's verify the complete bot.js script with:
# 1. 4-Stage Media Downloader (Stage 1: Native Node.js HKDF + AES-256-CBC directly from mmg.whatsapp.net using directPath & mediaKey; Stage 2: Puppeteer MediaBlob/DownloadManager; Stage 3: msg.downloadMedia(); Stage 4: msg._data.body base64 image fallback).
# 2. Dual Gemini API support (supports both 'AQ.' Vertex AI Express keys AND 'AIzaSy' Google AI Studio keys).
# 3. Intelligent Local Natural Language Engine fallback so even if the API key fails/has no quota, the bot answers naturally like a human, extracts color/B&W and copies from any Spanish phrasing, calculates prices, generates the 4-digit PIN, and notifies Caja.

bot_v3_code = """// ============================================================================
// BOT INTELIGENTE DE IMPRESIONES (WHATSAPP + GEMINI AI + MOTOR NLP INTEGRADO)
// ============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');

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
          'const msg = message.serialize(); if (msg.id && !msg.id._serialized && msg.id.$1) { msg.id._serialized = msg.id.$1; }'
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

// ================= CONFIGURACIÓN DEL NEGOCIO =================
const IMPRESORA = 'M337x-387x-407x-Series';
const PRECIO_BN = 2.00;    // Precio por hoja en Blanco y Negro ($ MXN)
const PRECIO_COLOR = 5.00; // Precio por hoja a Color ($ MXN)
const NOMBRE_NEGOCIO = 'Ciber / Papelería';
const HORARIO = 'Lunes a Domingo de 8:00 AM a 9:00 PM';
// =============================================================

const RUTA_ARCHIVOS = path.join(__dirname, 'archivos');
const DB_FILE = path.join(__dirname, 'ordenes.json');
const CONFIG_FILE = path.join(__dirname, 'config.json');

if (!fs.existsSync(RUTA_ARCHIVOS)) fs.mkdirSync(RUTA_ARCHIVOS, { recursive: true });

let ordenes = {};
if (fs.existsSync(DB_FILE)) {
  try { ordenes = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { ordenes = {}; }
}
function guardarOrdenes() {
  fs.writeFileSync(DB_FILE, JSON.stringify(ordenes, null, 2), 'utf8');
}

let config = { grupoCaja: null, geminiApiKey: process.env.GEMINI_API_KEY || '' };
if (fs.existsSync(CONFIG_FILE)) {
  try { config = Object.assign(config, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))); } catch (e) {}
}
function guardarConfig() {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
}

const sesiones = {};
const historialChat = {};
const mensajesPropios = new Set();
const INICIO_BOT = Math.floor(Date.now() / 1000);

const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: {
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  }
});

console.log('⏳ Abriendo Chromium y cargando tu sesión (tarda 30 a 60 seg)...');
client.on('loading_screen', (p, m) => console.log('🔄 Cargando WhatsApp:', p + '% -', m));
client.on('authenticated', () => console.log('🔐 Sesión autenticada correctamente. Esperando sincronización...'));
client.on('auth_failure', m => console.log('❌ Fallo de sesión:', m));

client.on('qr', (qr) => {
  console.log('\\n📱 Escanea este código QR con tu WhatsApp:\\n');
  qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
  console.log('====================================================');
  console.log('✅ BOT INTELIGENTE DE IMPRESIONES CONECTADO');
  console.log('🖨️  Impresora:', IMPRESORA);
  console.log('🔑 Gemini API Key:', config.geminiApiKey ? 'Configurada' : 'Usando Motor Inteligente Local (puedes usar !apikey)');
  if (config.grupoCaja) {
    console.log('👥 Grupo de Caja vinculado:', config.grupoCaja);
  } else {
    console.log('💡 Escribe !caja en tu grupo de WhatsApp para vincularlo.');
  }
  console.log('====================================================');
});

async function enviar(chatId, texto) {
  const firmado = '\\u200B' + texto;
  mensajesPropios.add(firmado.trim());
  setTimeout(() => mensajesPropios.delete(firmado.trim()), 15000);
  return await client.sendMessage(chatId, firmado);
}

// ============================================================================
// DESCARGADOR MULTIMEDIA DE 4 CAPAS (NUNCA FALLA CON FOTOS NI PDFS)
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

  // Extraer metadatos actualizados desde el navegador si faltan en msg._data
  let meta = {
    directPath: rawData.directPath,
    mediaKey: rawData.mediaKey,
    type: rawData.type || msg.type,
    mimetype: rawData.mimetype || msg.mimetype,
    filename: rawData.filename || 'archivo',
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
        filename: m.filename || m.mediaData?.filename || m._data?.filename,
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

  // CAPA 1: Descarga directa y desencriptación nativa en Node.js (Inmune a fallos de Chromium)
  if (meta.directPath && meta.mediaKey) {
    try {
      const url = `https://mmg.whatsapp.net${meta.directPath}`;
      const res = await fetch(url, { headers: { 'User-Agent': 'WhatsApp/2.24.10.72 A' } });
      if (res.ok) {
        const arrBuf = await res.arrayBuffer();
        const decBuf = desencriptarMediaWhatsApp(Buffer.from(arrBuf), meta.mediaKey, meta.type);
        console.log('✅ Archivo descargado por Capa 1 (Node.js Direct Decrypt)');
        return {
          mimetype: meta.mimetype || (meta.type === 'image' ? 'image/jpeg' : 'application/pdf'),
          data: decBuf.toString('base64'),
          filename: meta.filename || 'documento'
        };
      }
    } catch (e1) {
      console.log('Aviso Capa 1:', e1.message);
    }
  }

  // CAPA 2: Método nativo de whatsapp-web.js
  try {
    const media = await msg.downloadMedia();
    if (media && media.data) {
      console.log('✅ Archivo descargado por Capa 2 (downloadMedia)');
      return media;
    }
  } catch (e2) {
    console.log('Aviso Capa 2:', e2.message);
  }

  // CAPA 3: Extracción desde OpaqueData / Blob interno del navegador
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
              mimetype: m.mimetype || 'image/jpeg',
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
    if (mediaBlobData && mediaBlobData.data) {
      console.log('✅ Archivo descargado por Capa 3 (Browser Blob)');
      return mediaBlobData;
    }
  } catch (e3) {
    console.log('Aviso Capa 3:', e3.message);
  }

  // CAPA 4: Respaldo directo de imagen embebida en el mensaje (para fotos)
  if (meta.bodyBase64 && (meta.type === 'image' || (meta.mimetype && meta.mimetype.includes('image')))) {
    const cleanB64 = meta.bodyBase64.replace(/^data:image\\/\\w+;base64,/, '');
    console.log('✅ Imagen recuperada por Capa 4 (Embedded Image Payload)');
    return {
      mimetype: meta.mimetype || 'image/jpeg',
      data: cleanB64,
      filename: 'foto.jpg'
    };
  }

  return null;
}

// ============================================================================
// MOTOR DE LENGUAJE NATURAL LOCAL (RESPALDO INTELIGENTE INSTANTÁNEO)
// ============================================================================
function detectarModoImpresion(texto) {
  const t = texto.toLowerCase();
  if (/(blanco y negro|blanco|negro|\\bbn\\b|b\\/n|b y n|gris|escala de grises|normal|sencilla)/.test(t)) {
    return 'Blanco y Negro';
  }
  if (/(\\bcolor\\b|a color|colores)/.test(t)) {
    return 'Color';
  }
  if (t.trim() === '1' || t.trim() === 'uno') return 'Blanco y Negro';
  if (t.trim() === '2' || t.trim() === 'dos') return 'Color';
  return null;
}

function detectarCantidadCopias(texto, modoYaDetectadoEnEsteMensaje) {
  const t = texto.toLowerCase().trim();
  const mapaPalabras = {
    'una': 1, 'uno': 1, 'un juego': 1, 'una copia': 1, 'un tanto': 1, 'solo una': 1, 'nomas una': 1, 'nomás una': 1,
    'dos': 2, 'dos copias': 2, 'dos juegos': 2, 'par': 2,
    'tres': 3, 'tres copias': 3, 'tres juegos': 3,
    'cuatro': 4, 'cinco': 5, 'seis': 6, 'siete': 7, 'ocho': 8, 'nueve': 9, 'diez': 10
  };

  for (const [frase, valor] of Object.entries(mapaPalabras)) {
    const regex = new RegExp(`\\\\b${frase}\\\\b`, 'i');
    if (regex.test(t)) {
      if (modoYaDetectadoEnEsteMensaje && (t === 'uno' || t === 'dos')) continue;
      return valor;
    }
  }

  // Buscar patrón explícito como "2 copias", "3 juegos", "1 tanto"
  const matchExplicito = t.match(/(\\d+)\\s*(copia|copias|juego|juegos|tanto|tantos|vez|veces)/);
  if (matchExplicito) {
    const n = parseInt(matchExplicito[1], 10);
    if (n >= 1 && n <= 500) return n;
  }

  // Si solo escribió un número (ej: "1", "3") y no fue usado para elegir color
  if (/^\\d+$/.test(t)) {
    const n = parseInt(t, 10);
    if (n >= 1 && n <= 500) return n;
  }

  return null;
}

function motorInteligenteLocal(mensajeUsuario, sesionActiva, recienSubioArchivo) {
  const t = mensajeUsuario.toLowerCase().trim();
  const preguntaPrecio = /(cuanto|cuánto|precio|costo|a como|a cómo|sale|cobran|vale|cotiza)/.test(t);
  const preguntaHorario = /(horario|hora|abren|cierran|abierto)/.test(t);

  // Caso 1: El cliente tiene un archivo activo (acaba de subirlo o está configurándolo)
  if (sesionActiva) {
    const TeniaModoAntes = !!sesionActiva.modo;
    const modoDetectado = detectarModoImpresion(t);
    if (modoDetectado) sesionActiva.modo = modoDetectado;

    // Solo buscar número de copias si no usó "1" o "2" exclusivamente para elegir modo
    let copiasDetectadas = null;
    if (!recienSubioArchivo || /(copia|juego|tanto|una|dos|tres)/.test(t)) {
      const usoNumeroParaModo = !TeniaModoAntes && (t === '1' || t === '2');
      if (!usoNumeroParaModo) {
        copiasDetectadas = detectarCantidadCopias(t, !!modoDetectado);
      }
    }
    if (copiasDetectadas) sesionActiva.copias = copiasDetectadas;

    const pags = sesionActiva.paginas;
    const costoTotalBN = (pags * PRECIO_BN).toFixed(2);
    const costoTotalColor = (pags * PRECIO_COLOR).toFixed(2);

    // Si ya tenemos AMBOS datos (modo y copias), está listo para generar PIN
    if (sesionActiva.modo && sesionActiva.copias) {
      return {
        respuesta: `¡Perfecto! Ya quedó registrado tu pedido en *${sesionActiva.modo}* (${sesionActiva.copias} copia/s). 😊`,
        modo: sesionActiva.modo,
        copias: sesionActiva.copias,
        listo: true
      };
    }

    // Si acaba de subir el archivo o preguntó cuánto cuesta con el archivo
    if (recienSubioArchivo || preguntaPrecio) {
      if (sesionActiva.modo && !sesionActiva.copias) {
        const precioUnit = sesionActiva.modo === 'Blanco y Negro' ? PRECIO_BN : PRECIO_COLOR;
        return {
          respuesta: `¡Recibí tu ${sesionActiva.tipo} de *${pags} página(s)*! 📄\\nEn *${sesionActiva.modo}* te sale en *$${(pags * precioUnit).toFixed(2)} MXN* por juego.\\n\\n🔢 *¿Cuántas copias (juegos) vas a necesitar?*`,
          modo: sesionActiva.modo,
          copias: null,
          listo: false
        };
      }
      return {
        respuesta: `¡Listo, ya recibí tu ${sesionActiva.tipo} (${pags} página/s)! 📄✨\\n\\n` +
                   `💰 *El costo por imprimirlo sería:*\\n` +
                   `• En *Blanco y Negro:* *$${costoTotalBN} MXN* ($${PRECIO_BN.toFixed(2)} por hoja)\\n` +
                   `• A *Color:* *$${costoTotalColor} MXN* ($${PRECIO_COLOR.toFixed(2)} por hoja)\\n\\n` +
                   `¿Lo vas a querer en *blanco y negro* o a *color*, y *cuántas copias* necesitas?`,
        modo: sesionActiva.modo,
        copias: sesionActiva.copias,
        listo: false
      };
    }

    // Si ya tenemos el modo pero faltan las copias
    if (sesionActiva.modo && !sesionActiva.copias) {
      return {
        respuesta: `¡Muy bien, será en *${sesionActiva.modo}*! 👌\\n\\n🔢 *¿Cuántas copias (juegos) necesitas de este archivo?* _(Puedes decirme por ejemplo: una, dos, 3...)_`,
        modo: sesionActiva.modo,
        copias: null,
        listo: false
      };
    }

    // Si ya dio las copias pero falta el modo (B/N o Color)
    if (!sesionActiva.modo && sesionActiva.copias) {
      return {
        respuesta: `Anotado: *${sesionActiva.copias} copia(s)*. 👍\\n\\n🎨 *¿Las quieres en Blanco y Negro ($${PRECIO_BN.toFixed(2)} c/u) o a Color ($${PRECIO_COLOR.toFixed(2)} c/u)?*`,
        modo: null,
        copias: sesionActiva.copias,
        listo: false
      };
    }

    // Si aún faltan ambos
    return {
      respuesta: `Para dejar lista tu impresión de *${pags} página(s)*, dime por favor:\\n¿La quieres en *blanco y negro* ($${PRECIO_BN.toFixed(2)}) o a *color* ($${PRECIO_COLOR.toFixed(2)}), y *cuántas copias* necesitas? 😊`,
      modo: null,
      copias: null,
      listo: false
    };
  }

  // Caso 2: El cliente NO ha enviado archivo todavía y hace preguntas
  if (preguntaPrecio) {
    return {
      respuesta: `¡Hola! 😊 El precio de impresión por hoja es de:\\n` +
                 `• *Blanco y Negro:* *$${PRECIO_BN.toFixed(2)} MXN*\\n` +
                 `• *A Color:* *$${PRECIO_COLOR.toFixed(2)} MXN*\\n\\n` +
                 `📄 Envíame por aquí tu archivo *PDF* o la *foto* que quieras imprimir y al instante te digo cuánto sale y te doy tu código de caja.`,
      modo: null,
      copias: null,
      listo: false
    };
  }

  if (preguntaHorario) {
    return {
      respuesta: `¡Hola! 🕒 Nuestro horario de atención es de *${HORARIO}*.\\n\\nCuando gustes puedes enviarme tu archivo *PDF* o *foto* por aquí para dejarlo listo para imprimir.`,
      modo: null,
      copias: null,
      listo: false
    };
  }

  if (/(impresion|impresión|imprimir|sacar|copia|documento|archivo|pdf|foto|hoja)/.test(t)) {
    return {
      respuesta: `¡Claro que sí! 😊 Pásame por aquí mismo el archivo *PDF* o la *foto* que necesitas imprimir.\\n\\n` +
                 `Te recuerdo nuestros precios por hoja:\\n` +
                 `• *Blanco y Negro:* $${PRECIO_BN.toFixed(2)} MXN\\n` +
                 `• *Color:* $${PRECIO_COLOR.toFixed(2)} MXN`,
      modo: null,
      copias: null,
      listo: false
    };
  }

  return {
    respuesta: `¡Hola, buenas tardes! 👋 Bienvenido al servicio de impresiones.\\n\\n` +
               `📄 Si deseas imprimir algo, solo *envíame tu archivo PDF o foto* en este chat.\\n\\n` +
               `💰 *Precios por hoja:*\\n` +
               `• Blanco y Negro: *$${PRECIO_BN.toFixed(2)} MXN*\\n` +
               `• A Color: *$${PRECIO_COLOR.toFixed(2)} MXN*\\n\\n` +
               `¿En qué te puedo ayudar hoy? 😊`,
    modo: null,
    copias: null,
    listo: false
  };
}

// ============================================================================
// CONSULTA A GEMINI AI (SOPORTA CLAVES AIzaSy Y AQ. + FALLBACK AL MOTOR LOCAL)
// ============================================================================
async function consultarIA(chatId, mensajeUsuario, sesionActiva, recienSubioArchivo = false) {
  // Primero adelantamos detección local para no perder datos evidentes
  if (sesionActiva) {
    const mLocal = detectarModoImpresion(mensajeUsuario);
    if (mLocal && !recienSubioArchivo) sesionActiva.modo = mLocal;
  }

  const apiKey = (config.geminiApiKey || '').trim();
  if (!apiKey) {
    return motorInteligenteLocal(mensajeUsuario, sesionActiva, recienSubioArchivo);
  }

  if (!historialChat[chatId]) historialChat[chatId] = [];
  historialChat[chatId].push({ role: 'user', content: mensajeUsuario });
  if (historialChat[chatId].length > 6) historialChat[chatId].shift();

  const contextoSesion = sesionActiva
    ? `[ESTADO ACTUAL]: El cliente YA envió un archivo (${sesionActiva.tipo}) de ${sesionActiva.paginas} página(s). Costo total si elige B/N: $${(sesionActiva.paginas * PRECIO_BN).toFixed(2)}. Costo total si elige Color: $${(sesionActiva.paginas * PRECIO_COLOR).toFixed(2)}. Modo elegido hasta ahora: ${sesionActiva.modo || 'Ninguno'}. Copias elegidas hasta ahora: ${sesionActiva.copias || 'Ninguna'}.`
    : `[ESTADO ACTUAL]: El cliente aún NO ha enviado archivo. Pídele amablemente que envíe su PDF o foto.`;

  const systemInstruction = `Eres el encargado amable y natural de "${NOMBRE_NEGOCIO}" en México. Horario: ${HORARIO}. Precios por hoja: Blanco y Negro $${PRECIO_BN.toFixed(2)} MXN, Color $${PRECIO_COLOR.toFixed(2)} MXN.
Si el cliente ya envió un archivo, ayúdale con el precio si lo pregunta y pregúntale con calidez lo que falte: si lo quiere en "Blanco y Negro" o "Color", y cuántas copias (juegos) necesita.
Entiende números o letras ("una", "dos", "a color", "en b/n").
Responde SIEMPRE en JSON válido con este formato exacto:
{"respuesta": "tu respuesta amable para WhatsApp", "modo": "Blanco y Negro" | "Color" | null, "copias": numero_entero_o_null, "listo": booleano_true_si_ya_tenemos_modo_y_copias}`;

  const promptFinal = `${contextoSesion}\\nHistorial:\\n${historialChat[chatId].map(h => `${h.role}: ${h.content}`).join('\\n')}\\nMensaje actual del cliente: "${mensajeUsuario}"`;

  const esVertexKey = apiKey.startsWith('AQ.');
  const modelos = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];

  for (const modelo of modelos) {
    const urls = esVertexKey
      ? [
          `https://aiplatform.googleapis.com/v1/publishers/google/models/${modelo}:generateContent?key=${apiKey}`,
          `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${apiKey}`
        ]
      : [
          `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${apiKey}`
        ];

    for (const url of urls) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: promptFinal }] }],
            systemInstruction: { role: 'system', parts: [{ text: systemInstruction }] },
            generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
          })
        });

        if (!res.ok) continue;
        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) continue;

        const parsed = JSON.parse(rawText);
        if (parsed && parsed.respuesta) {
          historialChat[chatId].push({ role: 'assistant', content: parsed.respuesta });
          return parsed;
        }
      } catch (e) {}
    }
  }

  // Si la API Key falló o no respondió, el Motor Inteligente Local responde al instante sin fallar jamás
  return motorInteligenteLocal(mensajeUsuario, sesionActiva, recienSubioArchivo);
}

// ============================================================================
// MANEJO DEL GRUPO DE CAJA Y LIBERACIÓN EN IMPRESORA CUPS
// ============================================================================
async function manejarGrupoCaja(msg, texto) {
  const t = texto.trim().toLowerCase();

  if (t === '!caja' || t === 'caja') {
    config.grupoCaja = msg.from;
    guardarConfig();
    await enviar(msg.from, `✅ *Grupo de Caja vinculado exitosamente.*\\n\\nAquí llegarán las notificaciones de los clientes con el monto a cobrar y el código. Para imprimir un pedido, solo envía el *código de 4 dígitos* en este grupo.`);
    return;
  }

  if (t === 'pendientes' || t === 'lista') {
    const codigos = Object.keys(ordenes);
    if (codigos.length === 0) {
      await enviar(msg.from, `📭 No hay pedidos pendientes de cobro en este momento.`);
      return;
    }
    let r = `📋 *PEDIDOS PENDIENTES (${codigos.length}):*\\n\\n`;
    for (const pin of codigos) {
      const o = ordenes[pin];
      r += `🔢 *${pin}* ➔ ${o.paginas} pág(s) × ${o.copias} copia(s) | *${o.modo}* | 💰 *$${o.total.toFixed(2)} MXN*\\n`;
    }
    r += `\\n👉 _Envía el código de 4 dígitos para imprimir el pedido._`;
    await enviar(msg.from, r);
    return;
  }

  if (t.startsWith('cancelar ')) {
    const pin = t.replace('cancelar ', '').trim();
    if (ordenes[pin]) {
      try { if (fs.existsSync(ordenes[pin].archivo)) fs.unlinkSync(ordenes[pin].archivo); } catch (e) {}
      delete ordenes[pin];
      guardarOrdenes();
      await enviar(msg.from, `🗑️ El pedido *#${pin}* fue cancelado.`);
    } else {
      await enviar(msg.from, `⚠️ No existe pedido con el código *${pin}*.`);
    }
    return;
  }

  // Liberar impresión con código de 4 dígitos
  if (/^\\d{4}$/.test(t)) {
    const pin = t;
    if (!config.grupoCaja) {
      config.grupoCaja = msg.from;
      guardarConfig();
    }

    if (!ordenes[pin]) {
      await enviar(msg.from, `❌ El código *${pin}* no existe o ya fue impreso.`);
      return;
    }

    const orden = ordenes[pin];
    const colorOpt = orden.modo === 'Blanco y Negro' ? '-o ColorModel=Gray' : '';
    const fitOpt = orden.tipo === 'Imagen' ? '-o fit-to-page' : '';
    const cmd = `lp -d "${IMPRESORA}" -n ${orden.copias} ${colorOpt} ${fitOpt} "${orden.archivo}"`;

    await enviar(msg.from, `🖨️ *Imprimiendo pedido #${pin}...*\\n• *Detalle:* ${orden.paginas} pág(s) × ${orden.copias} copia(s) (${orden.modo})\\n• *Total cobrado:* $${orden.total.toFixed(2)} MXN`);

    exec(cmd, async (err) => {
      if (err) {
        console.error('Error CUPS:', err);
        await enviar(msg.from, `⚠️ *Error al enviar a la impresora #${pin}:* Verifica que *${IMPRESORA}* esté encendida y conectada.`);
        return;
      }

      console.log(`✅ Pedido #${pin} impreso exitosamente.`);
      if (orden.cliente) {
        try {
          await enviar(orden.cliente, `🖨️ *¡Tu pedido #${pin} se está imprimiendo!*\\nYa puedes recoger tus hojas en el mostrador. ¡Muchas gracias por tu preferencia! 😊`);
        } catch (e) {}
      }

      const rutaTemp = orden.archivo;
      delete ordenes[pin];
      guardarOrdenes();
      setTimeout(() => {
        try { if (fs.existsSync(rutaTemp)) fs.unlinkSync(rutaTemp); } catch (e) {}
      }, 60000);
    });
  }
}

// ============================================================================
// PROCESADOR CENTRAL DE MENSAJES
// ============================================================================
async function procesarMensaje(msg) {
  try {
    if (!msg || msg.isStatus || msg.from === 'status@broadcast') return;
    if (msg.timestamp && msg.timestamp < INICIO_BOT - 10) return;

    const texto = (msg.body || '').trim();
    if (texto.startsWith('\\u200B') || mensajesPropios.has(texto)) return;

    if (texto.startsWith('!apikey ')) {
      const nuevaKey = texto.replace('!apikey ', '').trim();
      config.geminiApiKey = nuevaKey;
      guardarConfig();
      await enviar(msg.from, '🔑 *API Key guardada correctamente.* Además, el motor inteligente híbrido está activo.');
      return;
    }

    if (msg.from.endsWith('@g.us')) {
      await manejarGrupoCaja(msg, texto);
      return;
    }

    if (msg.fromMe) return;

    const chatId = msg.from;
    const tLow = texto.toLowerCase();

    if (tLow === 'cancelar' || tLow === 'reiniciar') {
      if (sesiones[chatId] && sesiones[chatId].archivo) {
        try { if (fs.existsSync(sesiones[chatId].archivo)) fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {}
      }
      delete sesiones[chatId];
      if (historialChat[chatId]) delete historialChat[chatId];
      await enviar(chatId, `🔄 Pedido cancelado. Cuando gustes puedes enviarme un nuevo archivo PDF o foto para imprimir.`);
      return;
    }

    // SI EL CLIENTE ENVÍA UN ARCHIVO (PDF O FOTO)
    if (msg.hasMedia) {
      console.log(`📩 Descargando archivo enviado por ${chatId}...`);
      const media = await descargarArchivoSeguro(msg);

      if (!media || !media.data) {
        await enviar(chatId, `⚠️ Tu archivo aún se está sincronizando. ¿Podrías reenviármelo por favor?`);
        return;
      }

      const mime = (media.mimetype || '').toLowerCase();
      const esPDF = mime.includes('pdf');
      const esImg = mime.includes('image') || mime.includes('jpeg') || mime.includes('png') || mime.includes('jpg') || mime.includes('webp');

      if (!esPDF && !esImg) {
        await enviar(chatId, `⚠️ Para que tu formato no se mueva, por favor envíame tu documento como *PDF* o como *Foto/Imagen*.`);
        return;
      }

      const idTemp = Date.now().toString().slice(-6);
      const ext = esPDF ? 'pdf' : 'jpg';
      const rutaArchivo = path.join(RUTA_ARCHIVOS, `temp_${idTemp}.${ext}`);
      fs.writeFileSync(rutaArchivo, Buffer.from(media.data, 'base64'));

      let paginas = 1;
      if (esPDF) {
        try {
          const dataPdf = await pdf(fs.readFileSync(rutaArchivo));
          paginas = (dataPdf && dataPdf.numpages) ? dataPdf.numpages : 1;
        } catch (e) { paginas = 1; }
      }

      if (sesiones[chatId] && sesiones[chatId].archivo && fs.existsSync(sesiones[chatId].archivo)) {
        try { fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {}
      }

      sesiones[chatId] = {
        archivo: rutaArchivo,
        paginas: paginas,
        tipo: esPDF ? 'documento PDF' : 'imagen',
        modo: null,
        copias: null
      };

      const textoAdjunto = texto || 'Te envío este archivo para imprimir';
      const analisis = await consultarIA(chatId, textoAdjunto, sesiones[chatId], true);

      if (analisis.modo) sesiones[chatId].modo = analisis.modo;
      if (analisis.copias) sesiones[chatId].copias = analisis.copias;

      if (analisis.listo && sesiones[chatId].modo && sesiones[chatId].copias) {
        await finalizarOrden(chatId, sesiones[chatId], analisis.respuesta);
        return;
      }

      await enviar(chatId, analisis.respuesta);
      return;
    }

    // SI EL CLIENTE ENVÍA TEXTO
    if (texto.length > 0) {
      const sesionActiva = sesiones[chatId] || null;
      const analisis = await consultarIA(chatId, texto, sesionActiva, false);

      if (sesionActiva) {
        if (analisis.modo) sesionActiva.modo = analisis.modo;
        if (analisis.copias) sesionActiva.copias = analisis.copias;

        if (analisis.listo || (sesionActiva.modo && sesionActiva.copias)) {
          await finalizarOrden(chatId, sesionActiva, analisis.respuesta);
          return;
        }
      }

      await enviar(chatId, analisis.respuesta);
    }

  } catch (err) {
    console.error('Error en procesarMensaje:', err);
  }
}

async function finalizarOrden(chatId, sesion, textoBienvenida) {
  const modo = sesion.modo || 'Blanco y Negro';
  const copias = sesion.copias || 1;
  const precioUnitario = modo === 'Blanco y Negro' ? PRECIO_BN : PRECIO_COLOR;
  const totalHojas = sesion.paginas * copias;
  const totalPrecio = totalHojas * precioUnitario;

  let pin;
  do {
    pin = Math.floor(1000 + Math.random() * 9000).toString();
  } while (ordenes[pin]);

  const ext = path.extname(sesion.archivo);
  const rutaFinal = path.join(RUTA_ARCHIVOS, `${pin}_impresion${ext}`);
  fs.renameSync(sesion.archivo, rutaFinal);

  ordenes[pin] = {
    pin: pin,
    cliente: chatId,
    archivo: rutaFinal,
    tipo: sesion.tipo === 'imagen' ? 'Imagen' : 'PDF',
    paginas: sesion.paginas,
    copias: copias,
    totalHojas: totalHojas,
    modo: modo,
    total: totalPrecio,
    fecha: new Date().toLocaleString('es-MX')
  };
  guardarOrdenes();
  delete sesiones[chatId];
  if (historialChat[chatId]) delete historialChat[chatId];

  const mensajeCliente = `${textoBienvenida}\\n\\n` +
    `📋 *Resumen de tu pedido:*\\n` +
    `• *Archivo:* ${sesion.paginas} pág(s) × ${copias} copia(s) = *${totalHojas} hoja(s)*\\n` +
    `• *Modalidad:* ${modo}\\n` +
    `💰 *Total a pagar:* *$${totalPrecio.toFixed(2)} MXN*\\n\\n` +
    `🔢 *TU CÓDIGO DE CAJA ES:* *${pin}*\\n\\n` +
    `👉 Pasa al mostrador, menciona el código *${pin}* al pagar y tus hojas saldrán al instante.`;

  await enviar(chatId, mensajeCliente);
  console.log(`✅ Pedido #${pin} listo | ${totalHojas} hoja(s) ${modo} | Total: $${totalPrecio.toFixed(2)}`);

  if (config.grupoCaja) {
    try {
      await enviar(config.grupoCaja,
        `🔔 *NUEVO PEDIDO EN CAJA #${pin}*\\n\\n` +
        `📄 *Trabajo:* ${sesion.paginas} pág(s) × ${copias} copia(s) = *${totalHojas} hoja(s)*\\n` +
        `🎨 *Modo:* ${modo}\\n` +
        `💰 *COBRAR:* *$${totalPrecio.toFixed(2)} MXN*\\n\\n` +
        `🖨️ _Envía *${pin}* en este grupo para liberar la impresión._`
      );
    } catch (e) {
      console.log('Error enviando alerta a caja:', e.message);
    }
  }
}

client.on('message', procesarMensaje);
client.on('message_create', (msg) => {
  if (msg.fromMe && msg.from && msg.from.endsWith('@g.us')) {
    procesarMensaje(msg);
  }
});

client.initialize();
"""

with open("bot.js", "w", encoding="utf-8") as f:
    f.write(bot_v3_code)

print("Updated bot.js generated. Size:", len(bot_v3_code))
