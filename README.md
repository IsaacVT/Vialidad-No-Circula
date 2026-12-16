# 🚗 Alerta Hoy No Circula — CDMX y Edomex

Aplicación Web Progresiva (PWA) ligera y **100% privada** que informa en tiempo real si tu vehículo circula hoy o mañana en la **Ciudad de México y los 18 municipios conurbados del Estado de México**, integrando el calendario ordinario, el calendario sabatino y los comunicados oficiales de **Contingencia Ambiental de la CAMe** (activaciones y suspensiones).

Diseñada con arquitectura **Privacy-First**: tu placa y holograma nunca salen de tu teléfono. El servidor únicamente gestiona suscripciones anónimas de *Web Push* para despertar al *Service Worker* en segundo plano, donde el propio dispositivo evalúa localmente si la alerta aplica a tu vehículo.

---

## ✨ Características principales

* **Privacidad total por diseño:** La placa y el holograma se almacenan exclusivamente en `localStorage` e `IndexedDB` dentro del navegador del usuario. Ningún servidor recibe ni registra datos vehiculares.
* **Monitoreo oficial de la CAMe:** Consulta `gob.mx/comisionambiental` (con respaldo en `aire.cdmx.gob.mx`), distingue restricciones por fecha exacta (`hoy` y `mañana`) y detecta automáticamente cuando se **activa** o **suspende** una Contingencia Ambiental (Fase I / Doble Hoy No Circula y Fase II).
* **Alertas con la app cerrada (Web Push):** Mediante `sw.js` y llaves VAPID, el dispositivo recibe notificaciones push en segundo plano incluso con la aplicación cerrada y la pantalla bloqueada.
* **Reglas ordinarias y sabatinas integradas:** Muestra en pantalla la operación ordinaria del día (engomado, terminaciones restringidas y horario) y calcula automáticamente descansos entre semana y sábados (1°, 2°, 3°, 4° o 5° sábado del mes) para hologramas `0/00`, `1`, `2` y `Exento`.
* **Instalable como App móvil (PWA):** Compatible con acceso directo en pantalla de inicio en **iOS (Safari)** y **Android (Chrome)** sin pasar por tiendas de aplicaciones.

---

## 🏗️ Arquitectura y estructura del proyecto

```text
alerta-hoy-no-circula/
├── api/
│   ├── came.js               # Endpoint público con caché perimetral para consultas en vivo
│   ├── cron-push.js          # Verifica cambios de estado en CAMe y dispara Web Push anónimo
│   ├── subscribe.js          # Registra o elimina suscripciones push (validación estricta W3C)
│   └── vapid-public-key.js   # Expone la llave pública VAPID al cliente
├── lib/
│   ├── came-service.js       # Lógica pura de extracción y análisis por fecha de boletines CAMe
│   └── push-store.js         # Persistencia anónima en Upstash Redis REST (con respaldo en memoria)
├── index.html                # Interfaz móvil, motor local de reglas y sincronización con IndexedDB
├── sw.js                     # Service Worker para evaluación local en segundo plano
├── package.json              # Configuración ES Modules y dependencia web-push
└── vercel.json               # Programación base de tarea Cron en Vercel
```

### Flujo de privacidad en notificaciones

1. El servidor (`/api/cron-push`) detecta un cambio de estado oficial (`eventId` de activación o suspensión) y difunde una notificación técnica anónima a los endpoints suscritos.
2. El teléfono recibe el evento en `sw.js` **sin haber enviado nunca su placa**.
3. `sw.js` lee la placa guardada localmente en `IndexedDB`, calcula si la medida restringe o libera ese vehículo y muestra la notificación nativa del sistema operativo únicamente si corresponde.

---

## 🔒 Seguridad implementada

* **Cero exposición de datos personales:** `/api/subscribe` valida estrictamente la estructura estándar `PushSubscription` (`https:` endpoint y llaves `p256dh`/`auth`) y descarta cualquier campo adicional. Los identificadores en Redis se almacenan usando hashes `SHA-256`.
* **Protección del disparador Cron:** `/api/cron-push` exige el encabezado `Authorization: Bearer <CRON_SECRET>` validado en tiempo constante mediante `crypto.timingSafeEqual`.
* **Limpieza automática de suscripciones:** Los endpoints revocados o expirados (`HTTP 404` / `410`) se eliminan automáticamente del almacén.
* **Prevención de XSS en cliente:** Toda actualización dinámica del DOM en `index.html` utiliza `.textContent` sin inyección de HTML sin sanear.

---

## 🚀 Despliegue en Vercel

### 1. Requisitos previos
* Node.js 18 o superior.
* Cuenta en [GitHub](https://github.com) y [Vercel](https://vercel.com).

### 2. Instalación local y generación de llaves VAPID
Clona el repositorio, instala dependencias y genera tu par de llaves criptográficas VAPID:

```bash
git clone [https://github.com/TU_USUARIO/alerta-hoy-no-circula.git](https://github.com/TU_USUARIO/alerta-hoy-no-circula.git)
cd alerta-hoy-no-circula
npm install
npx web-push generate-vapid-keys
```

### 3. Base de datos Redis anónima (Upstash)
1. En el panel de tu proyecto en **Vercel**, ve a **Storage → Create Database** y selecciona **Upstash (Redis)** en su plan gratuito.
2. Conecta la base de datos al proyecto; Vercel inyectará automáticamente `KV_REST_API_URL` y `KV_REST_API_TOKEN`.

### 4. Variables de entorno en Vercel
En **Settings → Environment Variables** (entorno *Production*), configura:

| Variable | Descripción | Ejemplo |
| :--- | :--- | :--- |
| `VAPID_PUBLIC_KEY` | Llave pública generada con `web-push` | `BEl62iUYgUivxIkv69yViEuiBIa...` |
| `VAPID_PRIVATE_KEY` | Llave privada generada con `web-push` | `UUxI4O8-FbRouAevSmBQ6o18hgE...` |
| `VAPID_SUBJECT` | Correo de contacto con prefijo `mailto:` | `mailto:soporte@tudominio.com` |
| `CRON_SECRET` | Token secreto para autorizar `/api/cron-push` | Cadena aleatoria generada con `openssl rand -hex 24` |

### 5. Monitoreo automático cada 10 minutos
El archivo `vercel.json` incluye un cron diario compatible con el plan Hobby de Vercel. Para cubrir los cortes habituales de la CAMe (**10:00, 15:00 y 20:00 hrs**) cada 10 minutos de forma gratuita:

1. Crea una tarea en [cron-job.org](https://cron-job.org) apuntando a `https://tu-proyecto.vercel.app/api/cron-push`.
2. Configura la frecuencia cada **10 minutos**.
3. Agrega en **Headers** el encabezado `Authorization` con valor `Bearer TU_CRON_SECRET`.

---

## 🧪 Prueba de notificaciones con la app cerrada

1. Abre la aplicación desplegada en tu celular, guarda tu placa y presiona **«🔔 Activar alertas con la app cerrada»**.
   * *Nota en iPhone (iOS 16.4+):* Primero debes tocar **Compartir → Agregar a pantalla de inicio** y abrir la app desde el ícono instalado.
2. Cierra la aplicación por completo y bloquea la pantalla del teléfono.
3. Ejecuta una prueba controlada desde tu terminal:

```bash
curl.exe -H 'Authorization: Bearer TU_CRON_SECRET' '[https://tu-proyecto.vercel.app/api/cron-push?force=1](https://tu-proyecto.vercel.app/api/cron-push?force=1)'
```

El servidor responderá con `{"ok":true,"isTest":true,...,"sent":1}` y el teléfono mostrará la notificación de verificación.

---

## 📄 Licencia

Proyecto de código abierto disponible bajo la licencia **GNU General Public License v3.0 (GPL-3.0)**.
