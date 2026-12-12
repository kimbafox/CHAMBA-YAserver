# Base de Datos y Cloudinary

## 📊 Base de Datos (PostgreSQL)

### Descripción

CHAMBA YA! utiliza **PostgreSQL** como base de datos relacional para almacenar:

- **Usuarios**: perfiles, contraseñas (hasheadas), datos personales, fotos
- **Ofertas de trabajo**: puestos disponibles, requisitos, ubicaciones, fotos
- **Solicitudes de empleo**: postulaciones de usuarios a ofertas
- **Mensajes**: comunicación durante entrevistas
- **Notificaciones**: historial de cambios de estado

### Schema (Estructura)

El esquema se inicializa automáticamente en `server/schema.sql` y contiene las tablas:

#### `users` - Perfil de usuario
```sql
id              BIGSERIAL PRIMARY KEY
email           TEXT UNIQUE NOT NULL
password_hash   TEXT NOT NULL (bcryptjs)
name            TEXT NOT NULL
id_card         TEXT UNIQUE NOT NULL
phone           TEXT NOT NULL
avatar_url      TEXT (Cloudinary URL)
description     TEXT
google_sub      TEXT UNIQUE (OAuth Google)
experience      TEXT
age             SMALLINT
department      TEXT
gender          TEXT
cell_number     TEXT
created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
```

#### `job_offers` - Ofertas de trabajo
```sql
id              BIGSERIAL PRIMARY KEY
user_id         BIGINT REFERENCES users(id) ON DELETE CASCADE
business_name   TEXT NOT NULL
job_title       TEXT NOT NULL
category        TEXT DEFAULT 'OTROS'
description     TEXT NOT NULL
requirements    TEXT
latitude        DOUBLE PRECISION NOT NULL
longitude       DOUBLE PRECISION NOT NULL
address         TEXT NOT NULL
image_url       TEXT (Cloudinary URL)
whatsapp_number TEXT
whatsapp_message TEXT
created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
```

#### `applications` - Solicitudes de empleo
```sql
id              BIGSERIAL PRIMARY KEY
job_offer_id    BIGINT REFERENCES job_offers(id) ON DELETE CASCADE
applicant_id    BIGINT REFERENCES users(id) ON DELETE CASCADE
status          TEXT DEFAULT 'pending' (pending, accepted, rejected)
created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
```

#### `interview_messages` - Mensajes de entrevista
```sql
id              BIGSERIAL PRIMARY KEY
application_id  BIGINT REFERENCES applications(id) ON DELETE CASCADE
sender_id       BIGINT REFERENCES users(id) ON DELETE CASCADE
message         TEXT NOT NULL
created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
```

### Variables de Entorno

```env
DATABASE_URL=postgresql://usuario:contraseña@host:puerto/base_datos
```

**Ejemplo en Railway:**
```env
DATABASE_URL=postgresql://postgres:password@postgres.railway.internal:5432/railway
```

### Conexión Segura

La aplicación usa:
- **Pool de conexiones** (`pg.Pool`) para manejar múltiples solicitudes
- **Consultas parametrizadas** para prevenir SQL injection
- **Preparación de sentencias** con `$1, $2, ...` en lugar de interpolación de strings

### Inicializar la Base de Datos

1. **Crear la base de datos en PostgreSQL:**
   ```sql
   CREATE DATABASE sinchamba;
   ```

2. **Ejecutar el esquema:**
   ```bash
   psql -d sinchamba -f server/schema.sql
   ```

3. **Configurar variables de entorno:**
   ```env
   DATABASE_URL=postgresql://usuario:contraseña@localhost:5432/sinchamba
   ```

---

## ☁️ Cloudinary (Almacenamiento de Imágenes)

### ¿Por qué Cloudinary?

Cloudinary gestiona la carga, almacenamiento y entrega de imágenes sin necesidad de un servidor de archivos adicional.

**Beneficios:**
- ✅ Almacenamiento escalable en la nube
- ✅ Redimensionamiento y transformación de imágenes automático
- ✅ Distribución rápida mediante CDN global
- ✅ Url públicas permanentes para las imágenes
- ✅ Control de acceso mediante API key

### Configuración

#### 1. Crear cuenta en Cloudinary

1. Ve a [cloudinary.com](https://cloudinary.com) y crea una cuenta gratuita
2. Accede al **Dashboard**
3. Copia tus credenciales:
   - **Cloud Name** (visible en el dashboard)
   - **API Key** (en Settings > API Keys)
   - **API Secret** (en Settings > API Keys)

#### 2. Configurar variables de entorno

En `server/.env`:

```env
CLOUDINARY_URL=cloudinary://api_key:api_secret@cloud_name
```

O por separado:

```env
CLOUDINARY_CLOUD_NAME=tu-cloud-name
CLOUDINARY_API_KEY=tu_api_key
CLOUDINARY_API_SECRET=tu_api_secret
```

**Nota:** `CLOUDINARY_URL` es la format reconocida por la librería `cloudinary` de npm.

### Uso en la API

#### Subir una imagen (perfil de usuario)

```javascript
// POST /auth/update-profile
{
  "avatar": "<base64_string_or_file>"
}
```

La API:
1. Valida que sea una imagen
2. Sube a Cloudinary
3. Guarda la URL pública en la BD
4. Retorna la URL al cliente

#### Subir imagen de oferta

```javascript
// POST /job-offers
{
  "business_name": "Mi negocio",
  "job_title": "Vendedor",
  "image": "<base64_string_or_file>",
  ...
}
```

#### Código de servidor (simplificado)

```javascript
import { v2 as cloudinary } from 'cloudinary';

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// Subir archivo
const result = await cloudinary.uploader.upload(filePath, {
  folder: 'sinchamba/avatars', // Organiza las imágenes
  resource_type: 'auto',
});

const imageUrl = result.secure_url; // URL HTTPS permanente
```

### Gestionar imágenes en Cloudinary

#### Dashboard

1. Accede a [cloudinary.com/console](https://cloudinary.com/console)
2. Ve a **Media Library** para ver todas las imágenes cargadas
3. Organiza con carpetas (ej: `sinchamba/avatars`, `sinchamba/offers`)
4. Elimina imágenes antiguas para controlar costos

#### Transformaciones de URL

Cloudinary permite modificar imágenes sin editar archivos:

```
https://res.cloudinary.com/{cloud_name}/image/upload/
  w_200,h_200,c_fill/
  v{version}/{public_id}
```

**Ejemplos:**
- Redimensionar a 200x200: `w_200,h_200,c_fill`
- Recortar circular: `r_max`
- Calidad automática: `q_auto`
- Formato WebP: `f_auto`

```javascript
// URL con transformaciones
const thumbnailUrl = `https://res.cloudinary.com/${cloud_name}/image/upload/w_100,h_100,c_fill/v${version}/${publicId}`;
```

---

## 🔐 Seguridad

### Variables Sensibles

**NUNCA publiques:**
```env
❌ DATABASE_URL
❌ JWT_SECRET
❌ CLOUDINARY_API_SECRET
❌ GOOGLE_CLIENT_ID (en server)
```

**Almacenarlas en:**
- Variables de entorno en producción (Railway, Heroku, AWS)
- Archivo `.env` local (nunca en git, agregar a `.gitignore`)
- Secretos del repositorio (GitHub Secrets para CI/CD)

### Validación de Imágenes

La API valida:
- Tamaño máximo (ej: 5MB)
- Tipo MIME (solo imágenes: `image/jpeg`, `image/png`, `image/webp`)
- Dimensiones mínimas

### Tokens JWT

Cada solicitud protegida incluye un token JWT que se valida en el servidor:

```
Authorization: Bearer <token_jwt>
```

El token incluye `user_id` y expira en 7 días.

---

## 📈 Monitoreo y Límites

### Límites de Cloudinary (Plan Gratuito)

- Almacenamiento: 25 GB
- Transformaciones ilimitadas
- Requests ilimitados
- Uso de banda ancha: Se carga cuando excedes límites

### Monitorar Uso

1. Ve al **Dashboard** de Cloudinary
2. Mira **Account & Usage** para ver:
   - Almacenamiento usado
   - Imágenes subidas
   - Transformaciones procesadas

### Optimizar Costos

- Usar transformaciones `q_auto,f_auto` para reducir tamaño
- Eliminar imágenes obsoletas
- Comprimir antes de subir

---

## 🐛 Troubleshooting

### "Cloudinary no inicializado"

**Causa:** Faltan variables de entorno

**Solución:**
```env
CLOUDINARY_CLOUD_NAME=tu_cloud
CLOUDINARY_API_KEY=tu_key
CLOUDINARY_API_SECRET=tu_secret
```

### "Fallo al subir imagen"

1. Verifica que el archivo sea una imagen válida
2. Verifica límites de tamaño (máx 5MB)
3. Revisa logs: `console.error(error.message)`
4. Verifica credenciales en Cloudinary

### "URL de imagen no carga"

1. Verifica que `secure_url` esté guardada en la BD
2. Revisa el `public_id` en Cloudinary
3. Comprueba transformaciones aplicadas

---

## 📚 Referencias

- [Documentación de Cloudinary](https://cloudinary.com/documentation/node_integration)
- [NPM: cloudinary](https://www.npmjs.com/package/cloudinary)
- [PostgreSQL Docs](https://www.postgresql.org/docs/)
- [Node.js pg (Postgres)](https://github.com/brianc/node-postgres)
