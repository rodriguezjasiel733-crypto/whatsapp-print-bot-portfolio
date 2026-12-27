# ADR 003: Subproceso Python aislado para procesamiento binario (PDF / HSV)

- **Estado:** Aceptada
- **Fecha:** 2026-12

## Contexto
Conforme el monolito `bot.js` creció hasta `3,022 líneas`, procesar imágenes, contar cobertura de tinta real, generar vistas previas, convertir a PDF y extraer archivos `.zip` dentro del mismo proceso de Node.js volvía el código difícil de mantener y propenso a errores de memoria o bloqueos en el flujo principal de mensajes.

## Decisión
Delegar el análisis de píxeles HSV (cobertura de tinta), la conversión a PDF, la extracción segura de ZIP (protección *anti zip-slip*) y la generación de vistas previas a un script aislado en Python 3.12 (`pipeline/img_to_pdf.py`), comunicado con Node.js mediante un protocolo simple y verificable (`OK|` / `ERR|`).

## Consecuencias (Ventajas y Desventajas)
- **Ventajas:** fallos o picos de memoria en un archivo pesado no tumban la sesión de WhatsApp; aprovecha librerías maduras de Python (Pillow / PyMuPDF) y mantiene el código separado por responsabilidad.
- **Desventajas / Retos:** añade la sobrecarga pequeña de invocar un subproceso y requiere empaquetar un runtime portátil de Python 3.12 para instalaciones en máquinas nuevas.
