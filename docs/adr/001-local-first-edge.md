# ADR 001: Arquitectura Local-First (Edge) en lugar de la nube

- **Estado:** Aceptada
- **Fecha:** 2026-12

## Contexto
El proyecto comenzó como dos paneles web públicos, pero al probarlos con usuarios reales (mi familia, sin experiencia técnica avanzada) quedó claro que eran complicados tanto para quien atiende como para los clientes. Al migrar a **WhatsApp** y conectar impresoras físicas por USB y Wi-Fi en un negocio real, también era indispensable seguir operando sin depender de un servidor en la nube costoso ni exponer impresoras domésticas directamente a Internet.

## Decisión
Ejecutar el bot, la cola de impresión y el almacenamiento JSON localmente en la PC de la papelería (**plano de datos**), y separar únicamente la administración remota, licencias y actualizaciones OTA por red privada (**plano de control**).

## Consecuencias (Ventajas y Desventajas)
- **Ventajas:** menor latencia con impresoras USB/Wi-Fi locales, cero costo mensual de servidor central para procesar PDFs y operación continua con el flujo que ya conoce cualquier persona (WhatsApp).
- **Desventajas / Retos:** el empaquetado e instalación en máquinas limpias (drivers, permisos y entorno) es mucho más exigente que desplegar una web en un solo servidor; además requiere mecanismos de respaldo y mantenimiento remoto seguro.
