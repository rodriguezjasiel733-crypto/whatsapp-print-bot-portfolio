# ADR 006: Primer contacto híbrido de baja latencia y ruteo de modelos consciente de cuota

- **Estado:** Aceptada
- **Fecha:** 2026-12

## Contexto
En atención a clientes reales por WhatsApp aparecieron dos fricciones opuestas al operar sobre la capa gratuita (*Free Tier*) de la API de Gemini:
1. **Latencia percibida en el primer mensaje:** agrupar renglones durante `2.8–4.3 s`, consultar un modelo de razonamiento pesado y sumar delay humano hacía que el primer saludo tardara varios segundos, generando incertidumbre de si el bot estaba en línea.
2. **Desperdicio de cuota en modelos frontera (`Top-3`):** usar los modelos de mayor capacidad y menor margen diario (`RPD`) en saludos iniciales, dudas generales sin archivo, transcripciones simples de notas de voz y pruebas de conexión agotaba prematuramente las peticiones que sí se necesitan en pedidos complejos, recortes de credenciales o validación de comprobantes.

También se evaluó integrar una llamada previa a la **Gemini Decisions API** (`/v1beta/decisions`) como clasificador/ruteador antes de cada turno.

## Decisión
1. **Primer contacto híbrido rápido (~0.6–1.8 s) solo en texto sin sesión activa:** cuando un cliente inicia conversación (o regresa tras `>= 15 min` de silencio o después de cerrar/cancelar un pedido previo), la ventana de agrupación baja a `600 ms` sin delay artificial. Saludos y preguntas directas de un solo eje (horario, ubicación, precios generales) se responden en `0 ms` de forma determinística (`0` gasto de cuota IA), mientras que preguntas abiertas o compuestas usan modelos rápidos `Flash / Flash-Lite` con `thinking: low`. A partir del 2.º mensaje (o si lo primero que envía el cliente es un archivo), el sistema vuelve automáticamente al ritmo paciente (`2.8 s`) y evita saludar dos veces si el archivo llega segundos después.
2. **Ruteo conservador consciente de cuota + nuevas bolsas gratuitas:** se preserva el `Top-3` al 100% en cualquier turno con archivo, sesión activa, `#PIN`, visión documental o comandos de mostrador, y se derivan únicamente el primer contacto, consultas sin archivo, notas de voz (con rescate automático a `Top-3` si el audio es ruidoso) y pings de conexión hacia colas independientes de `Gemini 3.x Flash`, `Flash-Lite` (`gemini-3.5-flash-lite`) y `Gemma 4` (`gemma-4-31b-it` / `gemma-4-26b-a4b-it`).
3. **Cooldown diferenciado (`RPM` vs `RPD` vs `404`):** se distingue entre límite por minuto (`~38–40 s` para recuperar modelos frontera en cuanto abre la siguiente ventana), cuota diaria agotada (`60 min`, confirmada por métrica explícita o regla de dos golpes consecutivos) y modelo no habilitado `404` (`6 h`), evitando esperas repetidas en cascada.
4. **Descarte de llamada extra a *Decisions API* en el camino crítico:** dado que el estado de sesión (`tieneArchivo / tienePIN / esAudio`) ya se conoce en `0.1 ms` en memoria local bajo la política conservadora, se descartó añadir un salto HTTPS extra (`+300–600 ms`) antes del primer mensaje.

## Consecuencias (Ventajas y Desventajas)
- **Ventajas:** presencia inmediata en el primer mensaje del cliente; ~55%+ de ahorro en peticiones de modelos frontera sin sacrificar precisión en ningún pedido activo; mayor resiliencia con múltiples bolsas de cuota independientes.
- **Desventajas / Retos:** requiere mantener sincronizados los puntos de reinicio de sesión (expiración, cancelación, cobro e inactividad de 15 min) y validar con pruebas de cronómetro real que no existan saludos duplicados al subir archivos.
