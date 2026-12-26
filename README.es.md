<p align="center">
  <img src="assets/evtivity-logo.svg" alt="EVtivity" width="80" height="80" />
</p>

<h1 align="center">EVtivity CSMS</h1>

<p align="center">
  <a href="https://github.com/EVtivity/evtivity-csms/releases/latest"><img src="https://img.shields.io/github/v/release/EVtivity/evtivity-csms?label=Release&color=4ade80" alt="Release" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml"><img src="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FEVtivity%2Fevtivity-csms%2Fbadges%2Fcoverage.json" alt="Coverage" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms/blob/main/LICENSE.md"><img src="https://img.shields.io/badge/License-BUSL--1.1-blue.svg" alt="License: BUSL-1.1" /></a>
  <img src="https://img.shields.io/badge/TypeScript-7.x-3178C6.svg" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D26-339933.svg" alt="Node.js" />
  <img src="https://img.shields.io/badge/OCPP-1.6%20%7C%202.0.1%20%7C%202.1-4ade80.svg" alt="OCPP" />
  <img src="https://img.shields.io/badge/OCPI-2.2.1%20%7C%202.3.0-4ade80.svg" alt="OCPI" />
</p>

<p align="center">
  <a href="https://evtivity.com"><img src="https://img.shields.io/badge/Website-evtivity.com-4ade80" alt="Website" /></a>
  <a href="https://discord.gg/kKdJxFRksz"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white" alt="Discord" /></a>
  <a href="https://www.linkedin.com/company/evtivity"><img src="https://img.shields.io/badge/LinkedIn-EVtivity-0A66C2?logo=linkedin&logoColor=white" alt="LinkedIn" /></a>
  <a href="https://x.com/EVtivity"><img src="https://img.shields.io/badge/X-%40EVtivity-000000?logo=x&logoColor=white" alt="X" /></a>
  <a href="https://www.youtube.com/@evtivity"><img src="https://img.shields.io/badge/YouTube-%40evtivity-FF0000?logo=youtube&logoColor=white" alt="YouTube" /></a>
  <a href="https://www.instagram.com/evtivity"><img src="https://img.shields.io/badge/Instagram-evtivity-E4405F?logo=instagram&logoColor=white" alt="Instagram" /></a>
  <a href="https://www.reddit.com/r/EVtivity"><img src="https://img.shields.io/badge/Reddit-r%2FEVtivity-FF4500?logo=reddit&logoColor=white" alt="Reddit" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <strong>Español</strong> ·
  <a href="README.zh.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a>
</p>

EVtivity es una plataforma de carga de vehículos eléctricos impulsada por IA. Su núcleo es un sistema de gestión de estaciones de carga (CSMS) compatible con OCPP 1.6, 2.0.1 y 2.1 para infraestructura de carga de vehículos eléctricos. Gestiona la comunicación WebSocket en tiempo real con las estaciones de carga, el roaming OCPI 2.2.1/2.3.0, ISO 15118 Plug and Charge, una API REST para operadores y dos frontends React para operadores y conductores.

La IA está integrada en el panel del operador. El asistente de IA responde preguntas sobre estaciones, sesiones, ingresos y operaciones, lee archivos adjuntos como la foto de la pantalla de un cargador, un PDF o un registro, y propone cambios que solo se ejecutan cuando el operador los confirma. La asistencia de soporte redacta respuestas a casos de soporte en el idioma del conductor. Ambos funcionan con Anthropic, OpenAI, Gemini o DeepSeek, y los secretos y datos personales se enmascaran antes de llegar al modelo.

## Arquitectura

```mermaid
graph TB
    subgraph Frontends
        CSMS[CSMS]
        Portal[Driver and Guest Charging Portal]
    end

    subgraph Backend Services
        API[REST API]
        OCPP[OCPP Server]
        OCPI[OCPI Server]
        Worker[Worker]
    end

    subgraph Data
        DB[(PostgreSQL)]
        Redis[(Redis)]
    end

    subgraph External
        Stations[Charging Stations]
        Partners[OCPI Partners]
    end

    CSMS -->|REST| API
    Portal -->|REST| API
    API <-->|pub/sub| Redis
    OCPP <-->|pub/sub| Redis
    OCPI <-->|pub/sub| Redis
    Worker --> DB
    Worker --> Redis
    API --> DB
    OCPP --> DB
    OCPI --> DB
    Stations -->|OCPP 1.6/2.0.1/2.1| OCPP
    Partners <-->|OCPI 2.2.1/2.3.0| OCPI
```

## Resumen de funciones

### Operaciones impulsadas por IA

| Función                         | Descripción                                                                                                                                                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asistente de IA                 | Preguntas sobre estaciones, sesiones, ingresos y operaciones en lenguaje natural. Las respuestas se transmiten en streaming y las conversaciones se guardan con búsqueda, cambio de nombre y eliminación                           |
| Análisis de imágenes y archivos | Adjunta imágenes (como la foto de la pantalla de un cargador) y archivos PDF, CSV, de texto, de registro y JSON                                                                                                                    |
| Cambios confirmados             | El asistente lee datos mediante herramientas de la API. Un cambio propuesto muestra una tarjeta de confirmación y solo se ejecuta cuando el operador lo confirma                                                                   |
| Análisis automáticos            | Notas de causa raíz sobre problemas de estaciones, sesiones y autorizaciones, para los sitios y estaciones que elijas                                                                                                              |
| Asistencia de soporte           | Redacta respuestas a casos de soporte en el idioma del conductor y notas internas en el del operador, con las fuentes consultadas                                                                                                  |
| Elección de proveedor           | Anthropic, OpenAI, Google Gemini o DeepSeek, por superficie o por usuario, con un nivel de esfuerzo                                                                                                                                |
| Enmascaramiento y protecciones  | Los secretos y datos personales se enmascaran en los resultados de las herramientas antes de llegar al modelo. La configuración, los secretos, los usuarios, los pagos y la seguridad de las estaciones quedan fuera de su alcance |
| Cinco idiomas                   | Responde en el idioma del operador: inglés, alemán, español, chino simplificado y chino tradicional                                                                                                                                |
| Límites y auditoría             | Límites de frecuencia por usuario y por sitio, un presupuesto diario de tokens por usuario y entradas de auditoría para los cambios hechos con el asistente                                                                        |

### Cumplimiento OCPP

| Función               | Descripción                                                                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Soporte de protocolo  | OCPP 1.6, 2.0.1 y 2.1 con operación multi-versión simultánea                                                                                               |
| Perfiles de seguridad | SP0 a SP3, incluida autenticación mTLS por certificado de cliente                                                                                          |
| Control remoto        | Iniciar/detener sesiones, reset, desbloquear conector, establecer perfil de carga                                                                          |
| Autorización local    | Listas de autorización por estación con sincronización gestionada por el operador                                                                          |
| Reservas              | Reserva a nivel de EVSE con monitorización de expiración y notificación al conductor                                                                       |
| Mensajes de estación  | Ocho plantillas por estado (disponible, ocupado, reservado, cargando, suspendido, descargando, en fallo, no disponible) renderizadas vía SetDisplayMessage |
| Plug and Charge       | PKI ISO 15118 con soporte de proveedor Hubject OPCP y proveedor manual                                                                                     |

### Gestión de estaciones

| Función                       | Descripción                                                                                                                                                                                                                                                    |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jerarquía multi-sitio         | Sitios, estaciones, EVSE y conectores con control de acceso por sitio por operador                                                                                                                                                                             |
| Monitorización en tiempo real | Estado de conector, actividad de sesión y valores del medidor en directo vía server-sent events                                                                                                                                                                |
| Imágenes de estación          | Subir, etiquetar y publicar imágenes por estación con bandera de visibilidad para conductores                                                                                                                                                                  |
| Gestión de firmware           | Campañas de firmware en toda la red con planificación por estación y seguimiento del estado                                                                                                                                                                    |
| Configuración                 | Plantillas de configuración con detección de deriva por estación y aplicación masiva                                                                                                                                                                           |
| Métricas de estación          | Cumplimiento de uptime NEVI, KPI de ChargeX, tasa de utilización e informes de tasa de fallos                                                                                                                                                                  |
| Horas populares               | Mapa de calor de frecuencia de sesiones por día y hora por estación                                                                                                                                                                                            |
| Diagnóstico remoto            | Disparar notificaciones de estado, recuperar diagnósticos, limpiar estados de fallo                                                                                                                                                                            |
| Mantenimiento por sitio       | Programar ventanas de mantenimiento únicas o inmediatas que ponen estaciones fuera de línea, cancelan reservas solapadas, opcionalmente detienen sesiones activas con notificación al conductor y muestran una insignia de Mantenimiento en la lista de sitios |
| Disposición del sitio         | Una representación 3D y 2D de cada sitio (aparcamiento, oficina o comercio, junto a la acera, depósito o personalizado) con el estado de las estaciones en vivo y una reproducción de cualquier día de los últimos 90 días                                     |
| Conectividad celular          | Estado de la SIM, sesiones de datos y alertas de SIM de Hologram o 1NCE, el nivel de señal del módem, la causa probable de cada desconexión y un reinicio de la red celular                                                                                    |
| Inventario de SIM             | Un registro por SIM con importación y exportación CSV, asignaciones a estaciones e historial de asignaciones                                                                                                                                                   |
| Planes de datos               | Conjuntos de ajustes OCPP para Wi-Fi o cable y para celular por estación o sitio, con compresión WebSocket, para mantener bajo el uso de datos celulares                                                                                                       |

### Carga inteligente

| Función                           | Descripción                                                                                                                                                                                                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gestión de carga                  | Presupuesto de potencia por sitio con asignación en partes iguales y por prioridad                                                                                                                                                                               |
| Perfiles de carga                 | Entrega de perfiles de carga OCPP con soporte de schedule compuesto                                                                                                                                                                                              |
| Carga según la ruta               | Planifica cada vehículo de flota en un sitio de tipo Depósito según su hora de salida y la energía que necesita, dentro de los límites de cuadros, circuitos y fases, con las horas más baratas primero, una vista de Disponibilidad de Flota y avisos de riesgo |
| Interfaz de depósito de autobuses | Interfaz WebSocket VDV 463 1.1.0 para sistemas de gestión de depósitos de autobuses e ITCS: recibe solicitudes de carga y envía información de carga en vivo y el estado de carga previsto                                                                       |
| Detección de inactividad          | Detección multi-señal (chargingState, medidor de potencia, estado) con periodo de gracia                                                                                                                                                                         |
| V2G                               | Seguimiento de estado de descarga vehículo-a-red vía chargingState de OCPP 2.1                                                                                                                                                                                   |

### Facturación y pagos

| Función                          | Descripción                                                                                                                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Motor de tarifas                 | Tarifas planas, por horario, día de la semana, estación, festivo y umbral de energía                                                                                          |
| Asignación de precios            | Asignación de grupos de tarifa a conductor, flota, estación y sitio con resolución por prioridad                                                                              |
| Split billing                    | Seguimiento de coste por segmento cuando la tarifa cambia durante una sesión                                                                                                  |
| Tarifas de inactividad y reserva | Tarifa por minuto de inactividad con periodo de gracia y tarifa por minuto de reserva                                                                                         |
| Multi-moneda                     | 10 monedas con formato Intl.NumberFormat                                                                                                                                      |
| Procesamiento de pagos           | Preautorización con Stripe y Adyen, captura, devoluciones parciales y completas                                                                                               |
| Carga de invitados               | Pago con tarjeta para conductores no autenticados vía código QR                                                                                                               |
| Terminales de pago               | Lectores de tarjetas en el cargador, controlados a través de la nube del proveedor del terminal. Proveedores simulado e ID TECH. ID TECH aún no está disponible en producción |
| Facturación                      | Recibos de sesión, extractos mensuales y reconciliación de ingresos                                                                                                           |
| Datos de pago en facturas        | Datos bancarios, una referencia de pago y un código QR EPC en las facturas en EUR                                                                                             |

### Roaming

| Función                         | Descripción                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------- |
| OCPI 2.2.1 / 2.3.0              | Roles CPO y eMSP con soporte de doble versión                                             |
| Gestión de partners             | Intercambio de credenciales, registro de endpoints y monitorización de estado de conexión |
| Publicación de ubicaciones      | Control de publicación por sitio con ajustes de visibilidad a nivel de partner            |
| Aprobación de roles de partners | Un partner OCPI nuevo no recibe ningún rol hasta que el operador apruebe uno              |
| Generación de CDR               | Creación automática de registros de detalle de carga y push a partners eMSP               |
| Autorización de tokens          | Autorización en tiempo real y offline de tokens externos de conductores                   |
| Comandos remotos                | Receptor de comandos CPO (START_SESSION, STOP_SESSION, RESERVE_NOW, UNLOCK_CONNECTOR)     |
| Búsqueda de estaciones roaming  | Navegación y búsqueda de estaciones de red partner desde el portal del conductor          |

### Experiencia del conductor

| Función               | Descripción                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------- |
| Portal del conductor  | Portal web mobile-first con escaneo QR, gestión de sesiones e historial                  |
| Búsqueda cercana      | Búsqueda con geolocalización, vista de mapa y disponibilidad en tiempo real              |
| Carga de invitados    | Flujo de carga sin cuenta con pago Stripe en la estación                                 |
| Panel de actividad    | Resumen mensual con energía, coste y millas estimadas por vehículo                       |
| Extractos mensuales   | Extractos itemizados por mes calendario                                                  |
| Favoritos             | Guardar y acceder rápidamente a estaciones frecuentes                                    |
| Gestión de flotas     | Agrupación en flotas con precios específicos y asignación de tokens a conductores        |
| Gestión de vehículos  | Perfiles de vehículo para estimación de energía-a-millas según eficiencia real           |
| Autoservicio RFID     | Los conductores añaden y gestionan sus tarjetas RFID desde el portal                     |
| Avatares              | Conductores y operadores crean un avatar generado o suben una foto                       |
| Notificaciones in-app | Campana de notificaciones en tiempo real con cajón de historial y preferencias por canal |
| Casos de soporte      | Tickets de soporte con enlace a sesiones, acciones de reembolso y adjuntos en S3         |
| Notificaciones        | Email y SMS para eventos de sesión, estado de pago, reservas y casos de soporte          |

### Sostenibilidad

| Función                       | Descripción                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| Seguimiento de carbono        | CO2 evitado por sesión calculado desde EPA eGRID e intensidad regional de Ember              |
| Regiones de carbono por sitio | Asignar una región de intensidad de carbono a cada sitio a partir de 60 factores precargados |
| Integración en el dashboard   | Tarjeta de CO2 evitado en el dashboard del operador con tendencia día a día                  |
| Visualización en sesiones     | Columna CO2 en tabla de sesiones y páginas de detalle para operador y conductor              |
| Informe de sostenibilidad     | Gráfico de tendencia mensual, desglose por sitio, equivalente en árboles y exportación CSV   |
| Integración con el portal     | Impacto de carbono en recibos, extractos mensuales y página de actividad                     |

### Seguridad y acceso

| Función                    | Descripción                                                                                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Autenticación              | Auth basada en JWT con control de acceso por rol para operadores y conductores                                                                             |
| SAML SSO                   | Inicio de sesión único SAML 2.0 con IdP configurable, autoaprovisionamiento y mapeo de atributos                                                           |
| Claves de API              | Claves API de larga duración para acceso programático que heredan el acceso a sitios del creador                                                           |
| Auth multifactor           | Opciones de app TOTP, código por email y código por SMS, códigos de recuperación y MFA obligatoria para todos los operadores, roles elegidos o conductores |
| Llaves de acceso           | Llaves de acceso y llaves de seguridad FIDO2 como segundo factor, con inicio de sesión opcional sin contraseña                                             |
| Política de contraseñas    | Una política de contraseñas para operadores y conductores, con duraciones de sesión separadas                                                              |
| Avisos de seguridad        | Un aviso por email o SMS cuando cambia un factor de inicio de sesión, el número de teléfono o el email, o se crea una clave de API                         |
| Control de acceso a sitios | Asignación por operador con denegación por defecto                                                                                                         |
| Verificación de email      | Verificación de cuenta en el autorregistro del conductor antes del acceso al portal                                                                        |
| Protección anti-bots       | Google reCAPTCHA v3 en el inicio de sesión de operadores y conductores                                                                                     |
| Audit logs                 | Registro de acciones del operador para cumplimiento y revisión de seguridad                                                                                |

### Informes y analítica

| Función                  | Descripción                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| Dashboards               | Gráficos en tiempo real de ingresos, energía, sesiones y estado de conectores                |
| Dashboard personalizable | Cada usuario ordena y oculta los gráficos en vivo del dashboard                              |
| Informes                 | 9 tipos de informe, incluidos consumo de energía, ingresos, utilización y fallos             |
| Cumplimiento NEVI        | Seguimiento de uptime de estaciones y gestión de tiempos de inactividad excluidos según NEVI |
| Entrega programada       | Entrega automatizada de informes por email o FTP en horarios configurables                   |

### Notificaciones y mensajería

| Función                     | Descripción                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| Alertas basadas en eventos  | 41 tipos de evento OCPP configurables con destinatario, canal y plantilla por evento                      |
| Notificaciones al conductor | Notificaciones de sesión, pago, reservas y soporte por conductor                                          |
| Canales                     | Email (SMTP), SMS (Twilio), webhook y entrega in-app                                                      |
| Webhooks firmados           | Los webhooks salientes llevan una cabecera `X-EVtivity-Signature` creada con un secreto de firma generado |
| Editor de plantillas        | Editor WYSIWYG para email con inserción de variables por arrastrar-y-soltar y vista previa en vivo        |
| Layout de email             | Plantilla envolvente HTML configurable aplicada a todos los correos salientes                             |
| Historial de notificaciones | Registro de entrega con vista previa de email y expansión inline para SMS/push                            |

### Despliegue y operación

| Función                    | Descripción                                                                                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Opciones de despliegue     | Docker Compose, Helm chart de Kubernetes (Istio/Envoy Gateway) y AWS CDK (ECS)                                                                 |
| Escalado horizontal        | Servicios sin estado con registro de conexiones OCPP en Redis entre pods                                                                       |
| Auto-scaling               | HPA de Kubernetes para API y OCPP con estabilización de scale-down consciente de WebSocket                                                     |
| Rate limiting              | Rate limiting global y por endpoint configurable con límites separados para auth                                                               |
| Observabilidad             | Métricas Prometheus, dashboards Grafana, agregación de logs con Loki                                                                           |
| Almacenamiento de archivos | Amazon S3 o un proveedor compatible con S3 como MinIO o Wasabi                                                                                 |
| Retención de datos         | Retención de logs, valores de medición, historial de auditoría y datos de IA, configurada en el dashboard                                      |
| Información del sistema    | Versión y ajustes de cada proceso, con búsqueda y un filtro por sección                                                                        |
| Pruebas de conformidad     | Runner OCTT integrado para SUT de CSMS (OCPP 2.1, 2.0.1 y 1.6) y de estación (OCPP 2.1 y 1.6) con informe en dashboard y resultados por módulo |
| UI multi-idioma            | 5 idiomas: inglés, alemán, español, chino simplificado y tradicional                                                                           |
| Filtros responsivos        | Los controles de filtro colapsan en un dropdown en tablet y móvil en todas las listas                                                          |
| Página de servidor caído   | Página de error amigable con reintento cuando la API no responde, en CSMS y Portal                                                             |
| Gestión de releases        | Canales stable, alpha y beta. Cada release stable sube el Helm chart y la app de AWS CDK a su versión                                          |

## Despliegue

| Opción                   | Uso                                                  | Código                                                                        | Guía                                                                          |
| ------------------------ | ---------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Docker Compose           | Desarrollo local e instalaciones en un solo host     | `docker-compose.yml` en este repositorio                                      | [Docker Compose](https://www.evtivity.com/es/docs/deployment/docker-compose/) |
| Helm chart de Kubernetes | Producción en Kubernetes (Istio o Envoy Gateway)     | [EVtivity/evtivity-csms-helm](https://github.com/EVtivity/evtivity-csms-helm) | [Helm chart](https://www.evtivity.com/es/docs/deployment/helm-chart/)         |
| AWS CDK                  | Producción en AWS (ECS Fargate, Aurora, ElastiCache) | [EVtivity/evtivity-csms-cdk](https://github.com/EVtivity/evtivity-csms-cdk)   | [AWS](https://www.evtivity.com/es/docs/deployment/aws/)                       |

El Helm chart y la app de AWS CDK siguen solo las releases stable. Cada release stable los sube a su versión.

### Endpoints de servicio

Con el Helm chart, cada servicio se expone en su propio subdominio vía Gateway API:

| Servicio             | URL                                | Puerto público | Puerto interno |
| -------------------- | ---------------------------------- | -------------- | -------------- |
| Dashboard CSMS       | https://csms.your-domain.com       | 443            | 80             |
| Portal del conductor | https://portal.your-domain.com     | 443            | 80             |
| REST API             | https://api.your-domain.com        | 443            | 3001           |
| WebSocket OCPP       | wss://ocpp.your-domain.com         | 443            | 8080           |
| WebSocket OCPP TLS   | wss://\<load-balancer-ip\>         | 8443           | 8443           |
| Servidor OCPI        | https://ocpi.your-domain.com       | 443            | 3002           |
| Grafana              | https://grafana.your-domain.com    | 443            | 3000           |
| Prometheus           | https://prometheus.your-domain.com | 443            | 9090           |
| Documentación API    | https://api.your-domain.com/docs   | 443            | 3001           |

Todos los hostnames comparten una sola IP de load balancer. Los registros DNS de cada hostname deben apuntar a esa IP. OCPP TLS (puerto 8443) se aprovisiona como un servicio `LoadBalancer` separado para conexiones directas con Security Profile 3 (mTLS).

## Skills

[EVtivity Agent Skills](https://github.com/EVtivity/evtivity-skills) enseñan a tu agente de programación con IA a trabajar con EVtivity. Siguen el estándar abierto [Agent Skills](https://agentskills.io), así que los mismos skills funcionan en Claude Code, Codex, GitHub Copilot, Gemini CLI, Cursor y otros agentes.

| Skill                       | Te ayuda a                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| `evtivity-getting-started`  | Instalar y ejecutar EVtivity en local con Docker e iniciar sesión                                 |
| `evtivity-deployment`       | Desplegar y actualizar con Docker Compose, Helm o AWS CDK                                         |
| `evtivity-configuration`    | Configurar variables de entorno, secretos, autenticación, base de datos y seguridad de estaciones |
| `evtivity-csms`             | Usar el panel: sitios, estaciones, sesiones, conductores, usuarios, informes                      |
| `evtivity-billing`          | Fijar precios, conectar Stripe o Adyen, reembolsar y facturar                                     |
| `evtivity-energy`           | Limitar y repartir la potencia del sitio, perfiles de carga y salidas de flotas                   |
| `evtivity-local-controller` | Operar una pasarela del sitio que mantiene la carga durante una interrupción                      |
| `evtivity-portal`           | Usar el portal del conductor: buscar una estación, cargar, pagar, gestionar tarjetas              |
| `evtivity-mobile-app`       | Compilar, personalizar y publicar la app móvil del conductor                                      |
| `evtivity-integrations`     | Conectar webhooks, agentes de IA (servidor MCP) y proveedores de SIM                              |
| `evtivity-api`              | Usar la API REST: claves de API, códigos de error, rutas de comandos OCPP                         |
| `evtivity-simulator`        | Ejecutar estaciones OCPP 1.6, 2.0.1 y 2.1 simuladas y sesiones de carga                           |
| `evtivity-conformance`      | Enviar comandos OCPP, leer logs de mensajes y ejecutar pruebas de conformidad OCTT                |
| `evtivity-troubleshoot`     | Encontrar y corregir un servicio con fallos, la conexión de una estación o el inicio de sesión    |
| `evtivity-report-issue`     | Reunir la versión y logs sin datos sensibles y redactar un issue de GitHub                        |

Instálalos para cualquier agente:

```bash
npx skills add EVtivity/evtivity-skills
```

Las versiones de los skills usan las mismas etiquetas que EVtivity. Instala la etiqueta que coincide con tu despliegue. Los pull requests y las discusiones sobre nuevos skills son bienvenidos.

## Licencia

Copyright (c) 2025-2027 EVtivity. Todos los derechos reservados.

Puedes descargar y ejecutar el software para tus propias operaciones. No puedes copiar, redistribuir, hacer ingeniería inversa ni ofrecer el software como producto alojado o SaaS. No puedes venderlo ni cobrar a otros por acceder a él.

Consulta [LICENSE.md](LICENSE.md) para los términos completos. Para consultas de licencia, escribe a evtivity@gmail.com.
