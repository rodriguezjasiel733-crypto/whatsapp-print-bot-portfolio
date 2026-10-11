const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');
const pdf = require('pdf-page-counter');

const RUTA_ARCHIVOS = path.join(__dirname, 'archivos');
const DB_FILE = path.join(__dirname, 'ordenes.json');

let ordenes = {};
if (fs.existsSync(DB_FILE)) {
  try { ordenes = JSON.parse(fs.readFileSync(DB_FILE)); } catch (e) { ordenes = {}; }
}

function guardarOrdenes() {
  fs.writeFileSync(DB_FILE, JSON.stringify(ordenes, null, 2));
}

const client = new Client({
  authStrategy: new LocalAuth(),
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
  console.log('\n✅ Bot de WhatsApp conectado y listo.');
});

client.on('message', async (msg) => {
  if (msg.hasMedia) {
    try {
      const media = await msg.downloadMedia();
      if (!media) return;

      const esPDF = media.mimetype.includes('pdf');
      const esImagen = media.mimetype.includes('image');

      if (!esPDF && !esImagen) {
        msg.reply('⚠️ Formato no admitido. Envía tu archivo en formato PDF o imagen.');
        return;
      }

      const pin = Math.floor(1000 + Math.random() * 9000).toString();
      const extension = esPDF ? 'pdf' : (media.mimetype.split('/')[1] || 'jpg');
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

      msg.reply(respuesta);
      console.log(`[NUEVA ORDEN] PIN: ${pin} | Páginas: ${paginas}`);
    } catch (error) {
      console.error('Error al procesar archivo:', error);
      msg.reply('Ocurrió un error al procesar tu archivo. Intenta enviarlo nuevamente.');
    }
  }
});

client.initialize();
