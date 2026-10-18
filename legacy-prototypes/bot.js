bot_js_content = """// ============================================================================
// BOT DE IMPRESIONES Y ASISTENTE INTELIGENTE POR WHATSAPP (100% WHATSAPP)
// ============================================================================
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

// --- PARCHE AUTOMATICO PARA WHATSAPP-WEB.JS (Corrige error "r: r" y "$1") ---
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
        console.log('🔧 Parche aplicado a Message.js exitosamente.');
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
        console.log('🔧 Parche aplicado a Utils.js exitosamente.');
      }
    }
  } catch (e) {
    console.log('Aviso al verificar parches:', e.message);
  }
}
aplicarParcheWWebJS();

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const pdf = require('pdf-page-counter');

// ================= CONFIGURACION DEL NEGOCIO =================
const IMPRESORA = 'M337x-387x-407x-Series';
const PRECIO_BN = 2.00;    // Precio por hoja en Blanco y Negro ($ MXN)
const PRECIO_COLOR = 5.00; // Precio por hoja a Color ($ MXN)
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

let config = { grupoCaja: null };
if (fs.existsSync(CONFIG_FILE)) {
  try { config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { config = { grupoCaja: null }; }
}
function guardarConfig() {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
}

// Estado de conversacion por cliente: { etapa, archivo, paginas, tipoArchivo, color, copias }
const sesiones = {};
const mensajesPropios = new Set();
const INICIO_BOT = Math.floor(Date.now() / 1000);

const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: {
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
  }
});

client.on('qr', (qr) => {
  console.log('\\n📱 Escanea este codigo QR con tu WhatsApp:\\n');
  qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
  console.log('====================================================');
  console.log('✅ BOT DE IMPRESIONES CONECTADO Y LISTO EN WHATSAPP');
  console.log('🖨️  Impresora configurada:', IMPRESORA);
  if (config.grupoCaja) {
    console.log('👥 Grupo de Caja vinculado:', config.grupoCaja);
  } else {
    console.log('💡 Escribe !caja en tu grupo de WhatsApp para vincularlo.');
  }
  console.log('====================================================');
});

// Funcion segura para enviar mensajes sin causar bucles
async function enviar(chatId, texto) {
  const firmado = '\\u200B' + texto;
  mensajesPropios.add(firmado.trim());
  setTimeout(() => mensajesPropios.delete(firmado.trim()), 15000);
  return await client.sendMessage(chatId, firmado);
}

// Normalizador de IDs y descarga multimedia a prueba de fallos (corrige @lid y $1)
async function descargarArchivoSeguro(msg) {
  if (msg.id && !msg.id._serialized) {
    const rem = (msg.id.remote && (msg.id.remote._serialized || msg.id.remote.$1)) || msg.id.remote;
    msg.id._serialized = msg.id.$1 || `${msg.id.fromMe}_${rem}_${msg.id.id}`;
  }
  const serializedId = msg.id._serialized;
  const rawId = msg.id.id;

  // Asegurar que el mensaje tenga _serialized dentro del navegador antes de descargar
  try {
    await client.pupPage.evaluate((sId, rId) => {
      const store = window.Store?.Msg || window.require?.('WAWebCollections')?.Msg;
      if (!store) return;
      let m = store.get(sId);
      if (!m && store.getModelsArray) {
        m = store.getModelsArray().find(x => x?.id?.id === rId || x?.id?.$1 === sId || x?.id?._serialized === sId);
      }
      if (m && m.id && !m.id._serialized) {
        m.id._serialized = m.id.$1 || sId;
      }
    }, serializedId, rawId);
  } catch (e) {}

  // Intento 1: Metodo nativo ya parcheado
  try {
    const media = await msg.downloadMedia();
    if (media && media.data) return media;
  } catch (e1) {
    console.log('Reintentando descarga con metodo directo...');
  }

  // Intento 2: Busqueda directa en memoria de WhatsApp Web por ID corto
  return await client.pupPage.evaluate(async (sId, rId) => {
    const store = window.Store?.Msg || window.require?.('WAWebCollections')?.Msg;
    if (!store) return null;
    let m = store.get(sId);
    if (!m && store.getModelsArray) {
      m = store.getModelsArray().find(x => x?.id?.id === rId || x?.id?.$1 === sId || x?.id?._serialized === sId);
    }
    if (!m) return null;
    if (m.downloadMedia) {
      await m.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1 });
    }
    if (m.mediaData && m.mediaData.mediaBlob) {
      const blob = m.mediaData.mediaBlob.forceToBlob ? m.mediaData.mediaBlob.forceToBlob() : m.mediaData.mediaBlob;
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64 = reader.result.split(',')[1];
          resolve({ mimetype: m.mimetype || 'application/octet-stream', data: base64, filename: m.filename || 'archivo' });
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    }
    return null;
  }, serializedId, rawId);
}

// Interpretar cantidad de copias escritas con numero o letra
function extraerNumeroCopias(texto) {
  const limpio = texto.toLowerCase().trim();
  const mapaPalabras = {
    'una': 1, 'uno': 1, 'un': 1, '1': 1,
    'dos': 2, '2': 2,
    'tres': 3, '3': 3,
    'cuatro': 4, '4': 4,
    'cinco': 5, '5': 5,
    'seis': 6, '6': 6,
    'siete': 7, '7': 7,
    'ocho': 8, '8': 8,
    'nueve': 9, '9': 9,
    'diez': 10, '10': 10
  };
  if (mapaPalabras[limpio]) return mapaPalabras[limpio];
  const match = limpio.match(/\\b(\\d+)\\b/);
  if (match) {
    const num = parseInt(match[1], 10);
    if (num >= 1 && num <= 500) return num;
  }
  return null;
}

// Respuestas inteligentes para dudas del negocio
function respuestaAsistenteIA(texto) {
  const t = texto.toLowerCase().trim();

  if (/(precio|costo|cuanto cuesta|a como|tarifa|cuanto sale|valor|cobran)/.test(t)) {
    return `💬 *Lista de Precios de Impresión:*\\n\\n` +
           `• *Blanco y Negro:* $${PRECIO_BN.toFixed(2)} MXN por hoja\\n` +
           `• *A Color:* $${PRECIO_COLOR.toFixed(2)} MXN por hoja\\n\\n` +
           `📄 *¿Quieres imprimir algo?* Solo envíame tu archivo *PDF* o *Imagen* por aquí y yo te calculo el total y te doy tu código al instante.`;
  }

  if (/(horario|abierto|abren|cierran|hora)/.test(t)) {
    return `🕒 *Nuestro horario de atención es:*\\n${HORARIO}\\n\\n` +
           `Puedes enviarme tus archivos *PDF* o *fotos* por aquí para dejarlos listos y solo pasar por tus hojas.`;
  }

  if (/(como funciona|como imprimo|ayuda|instrucciones|que hago)/.test(t)) {
    return `✨ *Imprimir aquí es súper fácil:*\\n\\n` +
           `1️⃣ Envíame tu documento *PDF* o *Foto* en este chat.\\n` +
           `2️⃣ Te preguntaré si lo quieres a *Blanco y Negro* o *Color* y cuántas *copias* necesitas.\\n` +
           `3️⃣ Te daré el *total a pagar* y un *código de 4 dígitos*.\\n` +
           `4️⃣ Dices tu código en caja al pagar y tus hojas salen al momento. 🖨️`;
  }

  if (/(gracias|muchas gracias|ok|va|sale|perfecto)/.test(t)) {
    return `¡Con mucho gusto! 😊 Si necesitas imprimir otro documento, solo envíamelo por aquí.`;
  }

  return `¡Hola! 👋 Soy el asistente automático de impresiones.\\n\\n` +
         `📄 *Para imprimir:* Envíame directamente tu archivo *PDF* o *Imagen* en este chat.\\n\\n` +
         `💰 *Precios por hoja:*\\n` +
         `• Blanco y Negro: *$${PRECIO_BN.toFixed(2)}*\\n` +
         `• Color: *$${PRECIO_COLOR.toFixed(2)}*\\n\\n` +
         `_(También puedes preguntarme por horarios, precios o cómo funciona el servicio)_`;
}

// Manejo de mensajes en el GRUPO DE CAJA
async function manejarGrupoCaja(msg, texto) {
  const t = texto.trim().toLowerCase();

  if (t === '!caja' || t === 'caja') {
    config.grupoCaja = msg.from;
    guardarConfig();
    await enviar(msg.from, `✅ *Grupo de Caja configurado correctamente.*\\n\\nAquí llegarán las alertas de cada pedido nuevo y solo tendrás que enviar el *código de 4 dígitos* para que salgan las hojas.`);
    return;
  }

  if (t === 'pendientes' || t === 'lista') {
    const codigos = Object.keys(ordenes);
    if (codigos.length === 0) {
      await enviar(msg.from, `📭 No hay pedidos pendientes por imprimir en este momento.`);
      return;
    }
    let resp = `📋 *PEDIDOS PENDIENTES DE PAGO (${codigos.length}):*\\n\\n`;
    for (const pin of codigos) {
      const o = ordenes[pin];
      resp += `🔢 *${pin}* ➔ ${o.paginas} pág(s) | ${o.modo} | ${o.copias} copia(s) | 💰 *$${o.total.toFixed(2)}*\\n`;
    }
    resp += `\\n👉 _Envía únicamente el código de 4 dígitos para imprimirlo._`;
    await enviar(msg.from, resp);
    return;
  }

  if (t.startsWith('cancelar ')) {
    const pinCancelar = t.replace('cancelar ', '').trim();
    if (ordenes[pinCancelar]) {
      try { if (fs.existsSync(ordenes[pinCancelar].archivo)) fs.unlinkSync(ordenes[pinCancelar].archivo); } catch (e) {}
      delete ordenes[pinCancelar];
      guardarOrdenes();
      await enviar(msg.from, `🗑️ El pedido *#${pinCancelar}* fue cancelado y eliminado.`);
    } else {
      await enviar(msg.from, `⚠️ No se encontró ningún pedido con el código *${pinCancelar}*.`);
    }
    return;
  }

  // Si envian un codigo de 4 digitos en el grupo -> LIBERAR IMPRESION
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
    const opcionesColor = orden.modo === 'Blanco y Negro' ? '-o ColorModel=Gray' : '';
    const cmd = `lp -d "${IMPRESORA}" -n ${orden.copias} ${opcionesColor} "${orden.archivo}"`;

    await enviar(msg.from, `🖨️ *Enviando a impresora pedido #${pin}...*\\n• *Detalle:* ${orden.paginas} pág(s) × ${orden.copias} copia(s) (${orden.modo})\\n• *Total cobrado:* $${orden.total.toFixed(2)} MXN`);

    exec(cmd, async (err) => {
      if (err) {
        console.error('Error CUPS:', err);
        await enviar(msg.from, `⚠️ *Error al imprimir #${pin}:* Verifica que la impresora *${IMPRESORA}* esté encendida y conectada.`);
        return;
      }

      console.log(`✅ Pedido #${pin} impreso con exito.`);
      if (orden.cliente) {
        try {
          await enviar(orden.cliente, `🖨️ *¡Pago recibido!* Tu documento con código *${pin}* se está imprimiendo en este momento. ¡Muchas gracias por tu compra! 😊`);
        } catch (e) {}
      }

      // Borrar orden de pendientes y limpiar archivo tras 60 segundos
      const rutaTemp = orden.archivo;
      delete ordenes[pin];
      guardarOrdenes();
      setTimeout(() => {
        try { if (fs.existsSync(rutaTemp)) fs.unlinkSync(rutaTemp); } catch (e) {}
      }, 60000);
    });
  }
}

// Procesador principal de mensajes
async function procesarMensaje(msg) {
  try {
    if (!msg || msg.isStatus || msg.from === 'status@broadcast') return;
    if (msg.timestamp && msg.timestamp < INICIO_BOT - 10) return;

    const texto = (msg.body || '').trim();
    if (texto.startsWith('\\u200B') || mensajesPropios.has(texto)) return;

    const esGrupo = msg.from.endsWith('@g.us');

    // 1. Si el mensaje viene de un GRUPO (Caja)
    if (esGrupo) {
      await manejarGrupoCaja(msg, texto);
      return;
    }

    // Evitar que mensajes propios fuera de grupos disparen respuestas automaticas
    if (msg.fromMe) return;

    const chatId = msg.from;
    const tLow = texto.toLowerCase();

    // Comando para cancelar en cualquier momento
    if (tLow === 'cancelar' || tLow === 'reiniciar') {
      if (sesiones[chatId] && sesiones[chatId].archivo) {
        try { if (fs.existsSync(sesiones[chatId].archivo)) fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {}
      }
      delete sesiones[chatId];
      await enviar(chatId, `🔄 Proceso cancelado. Cuando gustes puedes enviarme un nuevo archivo *PDF* o *Imagen* para imprimir.`);
      return;
    }

    // 2. Si el cliente envia un ARCHIVO (PDF o Imagen)
    if (msg.hasMedia) {
      console.log(`📩 Descargando archivo de ${chatId}...`);
      await new Promise(r => setTimeout(r, 800));
      const media = await descargarArchivoSeguro(msg);

      if (!media || !media.data) {
        await enviar(chatId, `⚠️ No pude descargar tu archivo correctamente. ¿Podrías enviarlo nuevamente como documento PDF o imagen?`);
        return;
      }

      const mime = (media.mimetype || '').toLowerCase();
      const esPDF = mime.includes('pdf');
      const esImg = mime.includes('image') || mime.includes('jpeg') || mime.includes('png') || mime.includes('jpg');

      if (!esPDF && !esImg) {
        await enviar(chatId, `⚠️ Por ahora solo acepto archivos *PDF* o *Imágenes (fotos)* para garantizar que tu formato no se mueva. Por favor convierte tu documento a PDF y envíalo de nuevo.`);
        return;
      }

      const idTemp = Date.now().toString().slice(-6);
      const ext = esPDF ? 'pdf' : (mime.split('/')[1] || 'jpg').replace(/[^a-z0-9]/g, '');
      const rutaArchivo = path.join(RUTA_ARCHIVOS, `temp_${idTemp}.${ext}`);
      fs.writeFileSync(rutaArchivo, Buffer.from(media.data, 'base64'));

      let paginas = 1;
      if (esPDF) {
        try {
          const dataPdf = await pdf(fs.readFileSync(rutaArchivo));
          paginas = (dataPdf && dataPdf.numpages) ? dataPdf.numpages : 1;
        } catch (e) {
          paginas = 1;
        }
      }

      // Limpiar archivo anterior si habia una sesion inconclusa
      if (sesiones[chatId] && sesiones[chatId].archivo && fs.existsSync(sesiones[chatId].archivo)) {
        try { fs.unlinkSync(sesiones[chatId].archivo); } catch (e) {}
      }

      sesiones[chatId] = {
        etapa: 'ESPERANDO_COLOR',
        archivo: rutaArchivo,
        paginas: paginas,
        tipo: esPDF ? 'PDF' : 'Imagen',
        nombreOriginal: media.filename || `documento.${ext}`
      };

      await enviar(chatId,
        `📄 *¡Archivo recibido con éxito!*\\n` +
        `• *Tipo:* ${esPDF ? 'Documento PDF' : 'Imagen'}\\n` +
        `• *Hojas detectadas:* ${paginas}\\n\\n` +
        `🎨 *¿Cómo deseas tu impresión?*\\n` +
        `👉 Escribe *1* para *Blanco y Negro* ($${PRECIO_BN.toFixed(2)} c/u)\\n` +
        `👉 Escribe *2* para *Color* ($${PRECIO_COLOR.toFixed(2)} c/u)`
      );
      return;
    }

    // 3. Si el cliente esta en medio de configurar su impresion
    if (sesiones[chatId]) {
      const sesion = sesiones[chatId];

      if (sesion.etapa === 'ESPERANDO_COLOR') {
        let modo = null;
        if (tLow === '1' || /(blanco|negro|bn|b\\/n|gris)/.test(tLow)) {
          modo = 'Blanco y Negro';
        } else if (tLow === '2' || /(color|colores)/.test(tLow)) {
          modo = 'Color';
        }

        if (!modo) {
          await enviar(chatId, `Por favor indícame cómo deseas imprimirlo:\\n👉 Escribe *1* para *Blanco y Negro*\\n👉 Escribe *2* para *Color*\\n\\n_(O escribe *cancelar* para salir)_`);
          return;
        }

        sesion.modo = modo;
        sesion.etapa = 'ESPERANDO_COPIAS';
        await enviar(chatId,
          `👌 Perfecto, será en *${modo}*.\\n\\n` +
          `🔢 *¿Cuántas copias (juegos) necesitas de este archivo?*\\n` +
          `_(Escribe el número, por ejemplo: *1*, *2*, *3*...)_`
        );
        return;
      }

      if (sesion.etapa === 'ESPERANDO_COPIAS') {
        const copias = extraerNumeroCopias(texto);
        if (!copias) {
          await enviar(chatId, `Por favor escribe con número cuántas copias necesitas (por ejemplo: *1*, *2*, *3*...).`);
          return;
        }

        const precioUnitario = sesion.modo === 'Blanco y Negro' ? PRECIO_BN : PRECIO_COLOR;
        const totalHojas = sesion.paginas * copias;
        const totalPrecio = totalHojas * precioUnitario;

        // Generar codigo unico de 4 digitos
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
          paginas: sesion.paginas,
          copias: copias,
          totalHojas: totalHojas,
          modo: sesion.modo,
          total: totalPrecio,
          fecha: new Date().toLocaleString('es-MX')
        };
        guardarOrdenes();
        delete sesiones[chatId];

        await enviar(chatId,
          `✅ *¡Tu pedido está listo para imprimir!*\\n\\n` +
          `📋 *Resumen de tu impresión:*\\n` +
          `• *Páginas del archivo:* ${sesion.paginas}\\n` +
          `• *Copias solicitadas:* ${copias} (${totalHojas} hoja/s en total)\\n` +
          `• *Modalidad:* ${sesion.modo}\\n` +
          `💰 *Total a pagar:* *$${totalPrecio.toFixed(2)} MXN*\\n\\n` +
          `🔢 *TU CÓDIGO DE CAJA ES:* *${pin}*\\n\\n` +
          `👉 Pasa al mostrador, menciona el código *${pin}* al pagar y tus hojas saldrán de inmediato.`
        );

        console.log(`✅ Nuevo pedido #${pin} | ${totalHojas} hojas (${sesion.modo}) | Total: $${totalPrecio.toFixed(2)}`);

        // Avisar automaticamente al grupo de caja si ya esta registrado
        if (config.grupoCaja) {
          try {
            await enviar(config.grupoCaja,
              `🔔 *NUEVO PEDIDO EN CAJA #${pin}*\\n\\n` +
              `📄 *Archivo:* ${sesion.paginas} pág(s) × ${copias} copia(s) = *${totalHojas} hoja(s)*\\n` +
              `🎨 *Modo:* ${sesion.modo}\\n` +
              `💰 *COBRAR:* *$${totalPrecio.toFixed(2)} MXN*\\n\\n` +
              `🖨️ _Envía *${pin}* en este grupo para liberar la impresión._`
            );
          } catch (e) {
            console.log('No se pudo notificar al grupo de caja:', e.message);
          }
        }
        return;
      }
    }

    // 4. Si es un mensaje de texto general (Conversacion / Preguntas del negocio)
    if (texto.length > 0) {
      const respuesta = respuestaAsistenteIA(texto);
      await enviar(chatId, respuesta);
    }

  } catch (err) {
    console.error('Error general en procesarMensaje:', err);
  }
}

client.on('message', procesarMensaje);
client.on('message_create', (msg) => {
  // Permite que el cajero envie el codigo en el grupo incluso desde el mismo telefono del bot
  if (msg.fromMe && msg.from && msg.from.endsWith('@g.us')) {
    procesarMensaje(msg);
  }
});

client.initialize();
"""

with open("bot.js", "w", encoding="utf-8") as f:
    f.write(bot_js_content)

import zlib, base64
compressed = zlib.compress(bot_js_content.encode('utf-8'), level=9)
b64_z = base64.b64encode(compressed).decode('ascii')
print("Original len:", len(bot_js_content), "Compressed b64 len:", len(b64_z))
