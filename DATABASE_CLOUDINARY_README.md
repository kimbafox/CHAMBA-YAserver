# Base de datos y Cloudinary

## PostgreSQL

La API usa `DATABASE_URL` para conectarse a PostgreSQL mediante un pool de
conexiones. Para una base de datos nueva, ejecuta [schema.sql](schema.sql):

```powershell
psql $env:DATABASE_URL -f schema.sql
```

Ejecuta el comando desde `server` y usa una conexión con permisos para crear las
extensiones y tablas. Al iniciar, la API también aplica algunos cambios
compatibles mediante `ensureDatabaseSchema`; esto no sustituye la inicialización
del esquema completo.

El esquema contiene, entre otras, las tablas `users`, `user_photos`,
`job_offers`, `job_offer_images`, `applications` e `interview_messages`.
Los identificadores principales son UUID. Los datos se consultan y actualizan
mediante la API; el cliente Flutter no se conecta directamente a PostgreSQL.

## Cloudinary

En las variables privadas del servicio API, configura el valor **API
Environment variable** de Cloudinary:

```env
CLOUDINARY_URL=cloudinary://API_KEY:API_SECRET@CLOUD_NAME
```

Sustituye los marcadores por el valor completo de tu cuenta; no incluyas
espacios ni lo compartas, ya que contiene el secreto. La imagen de Railway solo
muestra el nombre de la variable, no permite comprobar su valor.

Como alternativa a la URL, configura las tres variables
`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` y `CLOUDINARY_API_SECRET`.
Si se configuran ambas opciones, se usa `CLOUDINARY_URL`. Reinicia o vuelve a
desplegar el servicio después de actualizar el código o las variables.

La app envía un archivo con `multipart/form-data` a `POST /uploads/images`
con autenticación. La API acepta un archivo de hasta 20 MB, lo envía a
Cloudinary en la carpeta `sinchamba/<id-de-usuario>` y devuelve su `secure_url`.
Las operaciones de perfil y ofertas guardan las URL en PostgreSQL; los archivos
se almacenan en Cloudinary. No se eliminan automáticamente las imágenes
anteriores.

## Diagnóstico

- **503 al subir:** falta configurar Cloudinary en el servicio que ejecuta la
  API o todavía se está usando una versión anterior del servidor.
- **El servicio no inicia:** revisa que la URL tenga el formato completo, o que
  las tres variables separadas estén presentes. No compartas los valores.
- **Fallo de subida:** revisa los registros privados del servidor y confirma
  credenciales, conectividad y límite de tamaño. No publiques los registros si
  contienen información sensible.

La configuración local de ejemplo está en [.env.example](.env.example). No
subas el archivo `.env`, `DATABASE_URL`, `JWT_SECRET` ni credenciales de
Cloudinary al repositorio o a Flutter.
