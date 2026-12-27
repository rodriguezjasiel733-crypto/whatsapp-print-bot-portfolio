# ADR 004: Defensa en profundidad en 4 anillos

- **Estado:** Aceptada
- **Fecha:** 2026-12

## Contexto
Durante las pruebas de empaquetado comercial en máquinas virtuales limpias quedó en evidencia que no bastaba con que el bot "funcionara": un cliente o tercero no debía poder ver datos personales del desarrollador, llaves de API en texto plano, accesos administrativos ni el código comercial completo. La seguridad y privacidad pasaron a ser un pilar central del diseño antes de salir a venta.

## Decisión
Implementar 4 capas independientes de protección:
1. Compilación del núcleo a bytecode V8 (`.jsc`) para dificultar la inspección trivial.
2. Bóveda cifrada local (`AES-256-GCM` + `HKDF` + vinculación al dispositivo / `DPAPI`).
3. Firmas digitales `Ed25519` en modo *fail-closed* para licencias y paquetes de actualización.
4. Aislamiento Zero-Trust en red privada (`Tailscale` con `tag:papeleria` y firewall restringido al puerto administrativo).

## Consecuencias (Ventajas y Desventajas)
- **Ventajas:** protege simultáneamente la privacidad del cliente final, la operación de la papelería y la propiedad intelectual y credenciales del autor; elimina fugas de datos en pantalla y disco.
- **Desventajas / Retos:** alargó considerablemente la etapa de empaquetado y pruebas en máquinas virtuales (cada ajuste de permisos, firewall o cifrado exigía validar todo de nuevo desde cero) y aumenta la disciplina operativa del administrador.
