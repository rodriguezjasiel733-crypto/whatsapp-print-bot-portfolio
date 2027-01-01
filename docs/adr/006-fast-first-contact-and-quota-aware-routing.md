# ADR 006: Cero esperas artificiales, primer contacto híbrido y ruteo de modelos con pensamiento mínimo Medium

- **Estado:** Aceptada
- **Fecha:** 2026-12

## Contexto
En atención a clientes reales por WhatsApp sobre la capa gratuita (*Free Tier*) de la API de Gemini se identificaron dos cuellos de botella:
1. **Esperas artificiales acumuladas:** sumar ventanas forzadas de espera en texto (`2.8–4.3 s`) más pausas simuladas de escritura (`1.05–2.2 s`) añadía varios segundos muertos por encima del tiempo real de inferencia del modelo.
2. **Desperdicio de cuota en modelos frontera (`Top-3`):** usar los modelos de menor margen diario (`RPD`) en saludos iniciales, dudas generales sin archivo, transcripciones simples de notas de voz y pings de conexión agotaba prematuramente las peticiones necesarias para pedidos reales, visión documental y mostrador.

## Decisión
1. **Eliminación de esperas forzadas + primer contacto híbrido:** se eliminaron los retardos artificiales en mensajes de texto y en el despacho de respuestas (conservando únicamente una micro-ventana asíncrona de `80 ms` para absorber ráfagas simultáneas como saludo + foto reenviada junta), de modo que el bot tarda estrictamente lo que toma procesar la petición. En primer contacto sin sesión activa, saludos y FAQs directas de un solo eje responden en `0 ms` de forma determinística (`0` gasto de cuota IA), activando protección anti-doble-saludo si el cliente sube un archivo enseguida.
2. **Pensamiento `medium` obligatorio como piso de calidad (nunca `low`):** todo modelo con soporte de razonamiento opera estrictamente en `thinkingLevel: 'medium'` por defecto y escala automáticamente a `'high'` en pedidos complejos o con múltiples ediciones, prohibiendo degradar a `'low'` para no sacrificar comprensión en ningún turno.
3. **Ruteo conservador consciente de cuota + nuevas bolsas gratuitas:** se preserva el `Top-3` al 100% en cualquier turno con archivo, sesión activa, `#PIN`, visión documental o comandos de mostrador, y se derivan únicamente el primer contacto, consultas sin archivo, notas de voz (con rescate automático a `Top-3` si el audio es ruidoso) y pings de conexión hacia colas independientes de `Gemini 3.x Flash`, `3.5 Flash-Lite` y `Gemma 4`.
4. **Cooldown diferenciado (`RPM` vs `RPD` vs `404`):** espera corta (`~38–40 s`) ante límites por minuto para recuperar modelos frontera de inmediato, `60 min` ante cuota diaria agotada (métrica explícita o segundo `429` consecutivo) y `6 h` ante `404`.

## Consecuencias (Ventajas y Desventajas)
- **Ventajas:** respuesta inmediata limitada solo al tiempo real de cómputo; calidad de razonamiento intacta (`medium`/`high` garantizado); ahorro de ~55%+ en modelos frontera y cero bloqueos repetidos ante cuotas agotadas.
- **Desventajas / Retos:** requiere mantener micro-agrupación asíncrona (`80 ms`) y cancelación limpia de turnos en vuelo si el cliente adjunta archivos inmediatamente después de escribir texto.
