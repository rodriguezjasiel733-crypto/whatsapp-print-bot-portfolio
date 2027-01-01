# Bot de Impresiones y Papelería Digital (`v0.1` → `v3.0.2`)

![CI](https://github.com/rodriguezjasiel733-crypto/whatsapp-print-bot-portfolio/actions/workflows/ci.yml/badge.svg)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![Architecture](https://img.shields.io/badge/Architecture-Local--First%20Edge-1e40af)
![Status](https://img.shields.io/badge/Status-Production%20Ready-059669)

Sistema de automatización de impresiones y escaneo por **WhatsApp**, diseñado para que cualquier negocio pequeño o papelería pueda operar **sin que el encargado necesite dominar una computadora** ni obligar a los clientes a aprender una página web nueva.

---

## Cómo nació este proyecto (El problema real y el pivote)

Antes de construir este bot trabajé en un ciber y vi lo rentable que puede ser el servicio de impresiones. Tuve que dejar ese trabajo para enfocarme en la escuela, pero me quedé con la idea de emprender el mío: compré una impresora, reparé otra que ya tenía y me dispuse a echarlo a andar.

El problema principal no era solo imprimir, sino **cómo operarlo fácilmente**: mis hermanos no manejan una computadora al 100% y mi mamá prácticamente no usa tecnología avanzada. No quería comprar equipo para dejarlo parado por ser difícil de usar.

### El primer intento (y por qué lo descarté)
Primero construí **dos paneles web públicos**:
1. Una página para que cualquier cliente subiera sus archivos desde un botón grande, configurara su impresión y recibiera un código.
2. Otro panel web para que en mostrador solo se ingresara ese código y salieran las hojas.

Cuando lo probé con mi mamá y mis hermanos, **ambos coincidieron en que seguía siendo demasiado enredoso** tanto para atender como para los clientes. En lugar de forzar una solución que la gente real no quería usar, me detuve a replantear la arquitectura con una pregunta sencilla:

> **¿Qué herramienta ya sabe usar absolutamente todo el mundo, incluso mi mamá?**  
> **WhatsApp.**

Ahí nació el bot. Comenzó como un script básico de reglas locales en Node.js (`90 líneas`) que recibía archivos y generaba un `#PIN`. Al ponerlo a funcionar con clientes reales, su *feedback* me fue mostrando bugs, casos límite y mejoras reales. Con el tiempo integré la **API de Gemini** para interpretar peticiones en lenguaje natural, un **pipeline en Python** para análisis de PDF/tinta, y finalmente evolucioné el sistema hasta una **plataforma modular lista para producción y venta**.

---

## Nota sobre este repositorio (Portafolio Público)

Este repositorio público documenta **la evolución real del proyecto**, desde el primer prototipo de 90 líneas hasta el pipeline Python y la arquitectura comercial v3:

- **`legacy-prototypes/bot.js`** *(ver historial de Git `v0.1.0` → `v0.4.0`)*: evolución cronológica real (`90 → 3,022 líneas`) **100% sanitizada**.
- **`pipeline/img_to_pdf.py`**: motor real en Python 3.12 para análisis de cobertura de tinta (HSV), conversión a PDF, extracción segura de `.zip` y vistas previas.
- **`docs/diagrams/` y `docs/adr/`**: arquitectura en 5 capas, seguridad en 4 anillos, OTA atómica y registros de decisión de arquitectura (*ADRs*).

*(Los módulos comerciales privados —bóveda cifrada `BPV1`, licenciamiento, instaladores y Panel Maestro de Flota— se resguardan en un repositorio privado separado.)*

---

## Arquitectura Global

![Arquitectura Global](docs/diagrams/diag_01_arquitectura_global.png)

<details>
<summary>Ver más diagramas técnicos (Flujo E2E, Pipeline IA, Seguridad 4 Anillos y OTA)</summary>

### Flujo End-to-End
![Flujo E2E](docs/diagrams/diag_02_flujo_secuencia_e2e.png)

### Pipeline de IA + Frontera Determinística
![Pipeline IA](docs/diagrams/diag_03_pipeline_ia_documental.png)

### Seguridad en 4 Anillos
![Seguridad](docs/diagrams/diag_04_seguridad_4_anillos.png)

### Gestión de Flota y OTA Atómica
![OTA](docs/diagrams/diag_05_ota_y_flota.png)

</details>

---

## Evolución del Proyecto (Historial de Tags)

| Tag | Fecha | Etapa | Qué cambió |
| :--- | :--- | :--- | :--- |
| `v0.1.0` | Oct 11, 2026 | Prototipo inicial | `90 líneas` — Listener de WhatsApp, detección de PDF y `#PIN` |
| `v0.1.1` | Oct 11, 2026 | Mostrador web | `191 líneas` — Panel Express + envío a impresora con `CUPS / lp` |
| `v0.2.0` | Oct 18, 2026 | Precios y Caja | `529 líneas` — Motor de tarifas y verificación en grupo de Caja |
| `v0.2.1` | Oct 18, 2026 | IA + Corte | `809 líneas` — Parsing multimodal con Gemini API y corte diario |
| `v0.2.2` | Oct 18, 2026 | Cola FIFO | `1,526 líneas` — Orquestación secuencial para evitar trabas |
| `v0.3.0` | Oct 19, 2026 | Escáner + Tinta | `1,728 líneas` — Escáner físico y cobro por cobertura de color |
| `v0.4.0` | Oct 26, 2026 | Techo del monolito | `3,022 líneas` — Última versión antes de migrar a arquitectura modular |
| `v1.0.0` | Dic 10, 2026 | Pipeline Python | Separación de procesamiento binario PDF / HSV a Python 3.12 |
| `v2.0.0` | Dic 26, 2026 | Arquitectura v3 | Documentación en 5 capas, 5 diagramas técnicos y ADRs |
| `v3.0.0` | Dic 30, 2026 | Portafolio y CI | GitHub Actions, política de seguridad y documentación completa |
| `v3.0.1` | Dic 30, 2026 | Blindaje CWE-862 | Autorización estricta self-chat en comandos admin privados y grupo Caja |
| `v3.0.2` | Dic 31, 2026 | Latencia y Cuota IA | Primer contacto híbrido rápido y ruteo conservador multi-bolsa (`ADR 006`) |

---

## Decisiones de Arquitectura (ADRs)

- [ADR 001 — Arquitectura Local-First (Edge)](docs/adr/001-local-first-edge.md)
- [ADR 002 — Frontera determinística entre IA y cobro](docs/adr/002-deterministic-pricing-boundary.md)
- [ADR 003 — Subproceso Python aislado (PDF / HSV)](docs/adr/003-isolated-python-pipeline.md)
- [ADR 004 — Defensa en profundidad en 4 anillos](docs/adr/004-four-ring-security.md)
- [ADR 005 — Actualizaciones OTA atómicas con rollback](docs/adr/005-atomic-ota-rollback.md)
- [ADR 006 — Primer contacto híbrido de baja latencia y ruteo consciente de cuota](docs/adr/006-fast-first-contact-and-quota-aware-routing.md)

---

## Retos técnicos más difíciles

Este proyecto tuvo dos etapas especialmente duras:

1. **El arranque (lógica local, impresoras y cálculo):** cuando el sistema funcionaba únicamente con reglas locales, aparecían errores constantes de arquitectura, drivers de impresión, lógica de estados y cálculos de cobro. Cada ajuste exigía probar con casos reales y feedback directo de clientes hasta volverlo estable.
2. **El empaquetado final y la seguridad (pruebas en máquinas virtuales limpias):** llevar el bot de "funciona en mi PC" a un producto listo para instalarse en otra computadora tomó varias semanas de iteraciones. Cada prueba en máquina virtual revelaba fallos nuevos —además del reto de cifrar el código fuente, evitar fugas de datos personales y asegurar la privacidad tanto del cliente final como del negocio y del desarrollador.

---

## Qué aprendí construyendo esto

- **Integración de APIs en un producto real:** conectar servicios externos (como la API de Gemini) para entender lenguaje natural sin ceder el control de reglas críticas como el cobro y la cola de impresión.
- **Depuración y pensamiento lógico de sistemas:** leer el feedback real de los errores para encontrar la causa raíz, planificar la arquitectura paso a paso, verificar y comprobar cada cambio (una habilidad que sigo perfeccionando día a día).
- **Seguridad y privacidad como pilar desde el diseño:** proteger credenciales, cifrar configuración sensible, auditar fugas de información personal y aislar el acceso remoto para no exponer ni al cliente ni a mí.
- **Empatía con el usuario real:** aprender a descartar una solución ya construida (los paneles web) cuando quienes realmente la iban a usar me demostraron que no era práctica.

---

## Estructura de este repositorio

```text
.
├── .github/workflows/ci.yml   # Chequeo de sintaxis JS/Python + escaneo anti-secretos
├── docs/
│   ├── adr/                   # Registros de decisión de arquitectura (6)
│   └── diagrams/              # Diagramas técnicos (5)
├── legacy-prototypes/bot.js   # Evolución v0.1.0 → v0.4.0 (ver historial de Git)
├── pipeline/img_to_pdf.py     # Pipeline Python 3.12 (PDF, HSV tinta, ZIP seguro)
├── .env.example
├── CHANGELOG.md
├── LICENSE
└── SECURITY.md
```
