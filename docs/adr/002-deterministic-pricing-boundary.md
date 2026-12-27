# ADR 002: Frontera determinística entre IA y cobro

- **Estado:** Aceptada
- **Fecha:** 2026-12

## Contexto
En las primeras versiones del bot toda la interacción dependía de lógica local rígida, lo que generaba muchos errores de interpretación, bugs de cálculo y una mala experiencia cuando los clientes escribían peticiones en lenguaje natural. Al integrar la **API de Gemini**, el entendimiento de mensajes mejoró drásticamente, pero confiarle directamente a un modelo probabilístico el cálculo de precios o la aprobación de pagos representaba un riesgo financiero inaceptable para un negocio real.

## Decisión
La IA únicamente clasifica e interpreta lenguaje natural (intención, copias, tipo de papel, tamaño, color y detección de comandos), mientras que el cálculo de totales, descuentos, validaciones de pago y despacho de impresoras vive exclusivamente en código determinístico.

## Consecuencias (Ventajas y Desventajas)
- **Ventajas:** precios exactos, reproducibles y auditables; los clientes pueden pedir impresiones con naturalidad por WhatsApp sin riesgo de que el modelo "invente" tarifas ni libere trabajos por error.
- **Desventajas / Retos:** exige mantener un contrato estructurado claro entre la salida de la IA y las reglas de negocio, además de manejar respaldos/reintentos si la API falla.
