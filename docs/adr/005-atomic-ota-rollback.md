# ADR 005: Actualizaciones OTA atómicas con rollback automático

- **Estado:** Aceptada
- **Fecha:** 2026-12

## Contexto
Durante semanas de pruebas en máquinas virtuales limpias, cada vez que surgía un bug había que reinstalar o copiar archivos manualmente, lo cual era lento y propenso a dejar el sistema en un estado roto. En producción con múltiples negocios, actualizar en persona deja de ser escalable.

## Decisión
Usar intercambio atómico de directorios (`current` ↔ `previous`) para las actualizaciones remotas (OTA), verificadas por firma digital `Ed25519` y un *health-check* posterior al arranque; si la nueva versión no responde correctamente, el agente revierte automáticamente a la versión anterior.

## Consecuencias (Ventajas y Desventajas)
- **Ventajas:** reduce el riesgo de dejar una papelería sin servicio por una actualización defectuosa y permite dar mantenimiento remoto a toda la flota desde un solo panel.
- **Desventajas / Retos:** exige resguardar estrictamente la llave privada de firma fuera de cualquier repositorio Git y mantener compatibilidad con los esquemas de configuración JSON existentes.
