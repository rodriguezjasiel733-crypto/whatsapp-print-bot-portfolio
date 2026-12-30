# Changelog

Todos los hitos relevantes de la evolución del bot de impresiones.

## [v3.0.0] - 2026-12-30
### Added
- Flujo de CI en GitHub Actions (`syntax check` + `secret scan`).
- `SECURITY.md`, `LICENSE` de portafolio y borradores finales de `README.md` y ADRs.

## [v2.0.0] - 2026-12-26
### Added
- 5 diagramas técnicos de arquitectura (Global, Flujo E2E, IA + Frontera Determinística, Seguridad 4 Anillos, OTA/Flota).
- 5 plantillas de Architecture Decision Records (`docs/adr/`).
- Actualización del pipeline `pipeline/img_to_pdf.py` a su versión madura v3.

## [v1.0.0] - 2026-12-10
### Added
- Extracción del procesamiento pesado binario (PDF, HSV cobertura de tinta, conversión de imágenes) a un módulo independiente en Python 3.12.

## [v0.4.0] - 2026-10-26
### Changed
- Pico del prototipo monolítico (`3,022 líneas` en `bot.js`) antes de migrar a una arquitectura modular.

## [v0.3.0] - 2026-10-19
### Added
- Integración de escáner físico y cobro según cobertura de color/tinta.

## [v0.2.2] - 2026-10-18
### Added
- Cola secuencial FIFO para impresión ordenada sin bloqueos.

## [v0.2.1] - 2026-10-18
### Added
- Interpretación multimodal con Gemini AI y corte de caja diario.

## [v0.2.0] - 2026-10-18
### Added
- Motor de tarifas y flujo de verificación en grupo de Caja / transferencias.

## [v0.1.1] - 2026-10-11
### Added
- Primer panel web local con Express y despacho a impresora mediante `CUPS / lp`.

## [v0.1.0] - 2026-10-11
### Added
- Primer prototipo funcional en Node.js (`90 líneas`): escucha en WhatsApp, conteo de páginas PDF y código `#PIN`.
