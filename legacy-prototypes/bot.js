cat << 'EOF' > ~/bot-impresiones/bot.js
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const pdf = require('pdf-page-counter');
const express = require('express');

const IMPRESORA = "M337x-387x-407x-Series";
const RUTA_ARCHIVOS = path.join(__dirname, 'archivos');
const DB_FILE = path.join(__dirname, 'ordenes.json');

if (!fs.existsSync(RUTA_ARCHIVOS)) {
  fs.mkdirSync(RUTA_ARCHIVOS, { recursive: true });
}

let ordenes = {};
if (fs.existsSync(DB_FILE)) {
  try { ordenes = JSON.parse(fs.readFileSync(DB_FILE)); } catch (e) { ordenes = {}; }
}

function guardarOrdenes() {
  fs.writeFileSync(DB_FILE, JSON.stringify(ordenes, null, 2));
}

// Servidor Web Local para el Mostrador (Puerto 3000)
const app = express();
app.use(express.json());

app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Mostrador WhatsApp</title>
      <style>
        body { font-family: system-ui, sans-serif; background: #111827; color: white; text-align: center; padding: 40px 15px; margin: 0; }
        .card { background: #1f2937; max-width: 380px; margin: 0 auto; padding: 25px; border-radius: 12px; box-shadow: 0 4px 15px rgba(0,0,0,0.4); }
        input { width: 100%; font-size: 32px; padding: 10px; text-align: center; border-radius: 8px; border: 1px solid #374151; background: #111827; color: #fff; box-sizing: border-box; }
        button { width: 100%; margin-top: 15px; font-size: 18px; font-weight: bold; padding: 14px; border: none; border-radius: 8px; background: #059669; color: white; cursor: pointer; }
        button:hover { background: #10b981; }
        #msg { margin-top: 20px; font-weight: bold; font-size: 16px; }
      </style>
    </head>
    <body>
      <div class="card">
        <h2>Panel de Cobro</h2>
        <p>Ingresa el PIN del cliente:</p>
        <input type="text" id="pin" placeholder="PIN" maxlength="4">
        <button onclick="liberar()">Cobrado: Imprimir</button>
        <p id="msg"></p>
      </div>
      <script>
        async function liberar() {
          const pin = document.getElementById('pin').value.trim();
          if(!pin) return;
          const res = await fetch('/liberar/' + pin, { method: 'POST' });
          const data = await res.json();
          const msg = document.getElementById('msg');
          if(data.status === 'ok') {
            msg.innerText = "✅ Imprimiendo: " + data.detalles;
            msg.style.color = "#34d399";
            document.getElementById('pin').value = '';
          } else {
            msg.innerText = "❌ " + data.msg;
            msg.style.color = "#f87171";
          }
        }
      </script>
    </body>
    </html>
  `);
});

app.post('/liberar/:pin', (req, res) => {
  const pin = req.params.pin;
  if (ordenes[pin]) {
    const orden = ordenes[pin];
    exec(`lp -d "${IMPRESORA}" "${orden.archivo}"`, (err) => {
      if (err) {
        return res.json({ status: 'error', msg: 'Error de impresión en la Samsung' });
      }
      const detalles = `${orden.paginas} pág(s) [${orden.tipo}]`;
      delete ordenes[pin];
      guardarOrdenes();
      return res.json({ status: 'ok', detalles });
    });
  } else {
    res.json({ status: 'error', msg: 'PIN no encontrado o ya cobrado' });
  }
});

app.listen(3000, '0.0.0.0', () => {
  console.log('🌐 Panel web de mostrador listo en: http://192.168.1.100:3000');
});

// Bot WhatsApp con fallback de versión web para evitar error de descarga
const client = new Client({
  authStrategy: new LocalAuth(),
  webVersionCache: {
    type: 'remote',
    remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.2412.54.html',
  },
  puppeteer: {
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu']
  }
});

client.on('qr', (qr) => {
  console.log('\n--- ESCANEA ESTE CÓDIGO CON WHATSAPP ---');
  qrcode.generate(qr, { small: true });
});

client.on('ready', () => {
  console.log('\n✅ Bot de WhatsApp conectado y listo para recibir archivos.');
});

async function procesarMensaje(msg) {
  if (msg.isStatus || msg.from.includes('@g.us')) return;

  if (msg.hasMedia) {
    console.log(`📩 Archivo detectado de: ${msg.from}`);
    try {
      await new Promise(r => setTimeout(r, 1000));
      const media = await msg.downloadMedia();
      if (!media || !media.data) {
        console.log('❌ Error: Archivo vacío o no accesible.');
        return;
      }

      const esPDF = media.mimetype ? media.mimetype.includes('pdf') : false;
      const esImagen = media.mimetype ? media.mimetype.includes('image') : false;

      if (!esPDF && !esImagen) {
        await client.sendMessage(msg.from, '⚠️ Solo se admiten documentos PDF o imágenes.');
        return;
      }

      const pin = Math.floor(1000 + Math.random() * 9000).toString();
      const extension = esPDF ? 'pdf' : ((media.mimetype && media.mimetype.split('/')[1]) || 'jpg');
      const fileName = `${pin}_doc.${extension}`;
      const filePath = path.join(RUTA_ARCHIVOS, fileName);

      fs.writeFileSync(filePath, Buffer.from(media.data, 'base64'));

      let paginas = 1;
      if (esPDF) {
        try {
          const dataBuffer = fs.readFileSync(filePath);
          const docInfo = await pdf(dataBuffer);
          paginas = docInfo.numpages;
        } catch (err) {
          paginas = 1;
        }
      }

      ordenes[pin] = {
        archivo: filePath,
        paginas: paginas,
        tipo: esPDF ? 'PDF' : 'Imagen',
        fecha: new Date().toISOString()
      };
      guardarOrdenes();

      const respuesta = `📄 *Archivo recibido con éxito*\n\n` +
                        `🔢 *CÓDIGO DE IMPRESIÓN:* *${pin}*\n` +
                        `📑 *Hojas:* ${paginas} página(s)\n\n` +
                        `👉 Muestra este código en el mostrador para pagar y recibir tus hojas.`;

      await client.sendMessage(msg.from, respuesta);
      console.log(`✅ [NUEVA ORDEN GENERADA] PIN: ${pin} | Páginas: ${paginas}`);
    } catch (error) {
      console.error('❌ Error al procesar el archivo:', error);
      await client.sendMessage(msg.from, 'Ocurrió un error al procesar tu documento. Intenta enviarlo de nuevo.');
    }
  }
}

client.on('message', procesarMensaje);
client.on('message_create', (msg) => {
  if (msg.fromMe) {
    procesarMensaje(msg);
  }
});

client.initialize();
EOF
