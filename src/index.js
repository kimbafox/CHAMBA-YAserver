import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { v2 as cloudinary } from 'cloudinary';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import pg from 'pg';
import { OAuth2Client } from 'google-auth-library';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

const { Pool } = pg;
const {
  DATABASE_URL,
  JWT_SECRET,
  PORT = 3000,
  CORS_ORIGIN,
  CLOUDINARY_CLOUD_NAME,
  CLOUDINARY_API_KEY,
  CLOUDINARY_API_SECRET,
  GOOGLE_CLIENT_ID,
  FIREBASE_SERVICE_ACCOUNT_JSON,
} = process.env;

if (!DATABASE_URL || !JWT_SECRET) {
  throw new Error('DATABASE_URL y JWT_SECRET son obligatorias.');
}

const pool = new Pool({ connectionString: DATABASE_URL });
const app = express();
const googleClient = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;
let firebaseMessaging = null;
const cloudinaryEnabled = Boolean(
  CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET,
);
const allowedOrigins = CORS_ORIGIN?.split(',').map((origin) => origin.trim()) ?? [];

if (FIREBASE_SERVICE_ACCOUNT_JSON) {
  try {
    const serviceAccount = JSON.parse(FIREBASE_SERVICE_ACCOUNT_JSON);
    const firebaseApp = getApps()[0] ?? initializeApp({
      credential: cert(serviceAccount),
    });
    firebaseMessaging = getMessaging(firebaseApp);
  } catch (error) {
    console.error('Firebase no se pudo inicializar:', error);
  }
}

if (cloudinaryEnabled) {
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
  });
}

app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Origen no autorizado.'));
  },
}));
app.use(express.json({ limit: '1mb' }));

async function ensureDatabaseSchema() {
  await pool.query(`
    ALTER TABLE job_offers
      ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'OTROS'
  `);
  await pool.query(`
    ALTER TABLE job_offers
      ADD COLUMN IF NOT EXISTS whatsapp_number TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS whatsapp_message TEXT NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS experience TEXT NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS age SMALLINT
      CHECK (age IS NULL OR age BETWEEN 14 AND 100)
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS department TEXT NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS gender TEXT NOT NULL DEFAULT ''
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS cell_number TEXT
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS web_link TEXT
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS reference TEXT
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS languages TEXT
  `);
  await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_photo_url TEXT
  `);
  await pool.query(`
    ALTER TABLE job_offers DROP CONSTRAINT IF EXISTS job_offers_category_check
  `);
  await pool.query(`
    ALTER TABLE job_offers
      ADD COLUMN IF NOT EXISTS job_type TEXT NOT NULL DEFAULT 'TIEMPO_COMPLETO',
      ADD COLUMN IF NOT EXISTS salary NUMERIC(10, 2) CHECK (salary IS NULL OR salary >= 0)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_profile_details (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 1500),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    ALTER TABLE applications
      ADD COLUMN IF NOT EXISTS interview_closed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS interview_delete_at TIMESTAMPTZ
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS device_tokens (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT PRIMARY KEY,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS applications_interview_delete_idx
      ON applications (interview_delete_at)
      WHERE interview_delete_at IS NOT NULL
  `);
}

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { message: 'Demasiados intentos. Espera 15 minutos e inténtalo otra vez.' },
});

const userColumns = `
  id, first_name AS "firstName", last_name AS "lastName", email,
  identity_card AS "identityCard", phone, bio, experience, age, department,
  gender, role, approval,
  cell_number AS "cellNumber",
  web_link AS "webLink",
  reference,
  languages,
  profile_photo_url AS "profilePhotoUrl",
  COALESCE((SELECT description FROM user_profile_details
    WHERE user_id = users.id), '') AS description,
  google_sub AS "googleSub",
  COALESCE((SELECT json_agg(image_url ORDER BY sort_order)
    FROM user_photos WHERE user_id = users.id), '[]'::json) AS "photoUrls"
`;
const jobCategories = new Set([
  'CAJERO',
  'COCINERO',
  'GUARDIA',
  'SUPERVISOR',
  'DISENADOR',
  'PROFESIONAL',
  'OTROS',
  'MESERO',
  'SECRETARIO',
]);
const jobTypes = new Set(['TIEMPO_COMPLETO', 'MEDIO_TIEMPO', 'TEMPORAL']);

function sendError(response, status, message) {
  response.status(status).json({ message });
}

function issueSession(user) {
  const accessToken = jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, {
    expiresIn: '7d',
  });
  return { accessToken, user };
}

function requireAuth(request, response, next) {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!token) return sendError(response, 401, 'Inicia sesión para continuar.');
  try {
    request.auth = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return sendError(response, 401, 'Tu sesión no es válida o expiró.');
  }
}

function requireCloudinary(_request, response, next) {
  if (!cloudinaryEnabled) {
    return sendError(response, 503, 'El almacenamiento de imágenes aún no está configurado.');
  }
  return next();
}

function uploadToCloudinary(file, folder) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: 'image',
        transformation: [{ width: 1600, crop: 'limit', quality: 'auto', fetch_format: 'auto' }],
      },
      (error, result) => error ? reject(error) : resolve(result.secure_url),
    );
    stream.end(file.buffer);
  });
}

function validImageUrls(urls, maximum) {
  return Array.isArray(urls) && urls.length <= maximum && urls.every((url) => {
    try {
      return new URL(url).protocol === 'https:';
    } catch {
      return false;
    }
  });
}

async function replaceImages(table, foreignKey, ownerId, imageUrls) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM ${table} WHERE ${foreignKey} = $1`, [ownerId]);
    for (const [index, imageUrl] of imageUrls.entries()) {
      await client.query(
        `INSERT INTO ${table} (${foreignKey}, image_url, sort_order) VALUES ($1, $2, $3)`,
        [ownerId, imageUrl, index],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function validPassword(password) {
  return typeof password === 'string' &&
    password.length >= 8 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /\d/.test(password);
}

function text(value, maxLength) {
  return typeof value === 'string' && value.trim() !== '' && value.trim().length <= maxLength;
}

function validCategory(category) {
  return typeof category === 'string' && jobCategories.has(category);
}

function parseJobExtras(body) {
  const jobType = body.jobType ?? 'TIEMPO_COMPLETO';
  if (typeof jobType !== 'string' || !jobTypes.has(jobType)) return null;
  const raw = body.salary;
  if (raw === undefined || raw === null || raw === '') return { jobType, salary: null };
  const salary = Number(raw);
  if (!Number.isFinite(salary) || salary < 0 || salary > 99999999) return null;
  return { jobType, salary };
}

function parseWhatsapp(body) {
  const number = String(body.whatsappNumber ?? '').trim();
  const message = String(body.whatsappMessage ?? '').trim();
  if ((number !== '' && !/^[67]\d{7}$/.test(number)) || message.length > 500) return null;
  if (number === '' && message !== '') return null;
  return { number, message };
}

async function googleProfile(idToken) {
  if (!googleClient) throw new Error('GOOGLE_CLIENT_ID no está configurada.');
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken,
      audience: GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email || !payload.email_verified) {
      const error = new Error('La cuenta de Google no tiene un correo verificado.');
      error.status = 401;
      throw error;
    }
    return payload;
  } catch (error) {
    if (error.status === 401) throw error;
    const verificationError = new Error(
      'No se pudo validar Google. Verifica que GOOGLE_CLIENT_ID coincida con el Client ID web de la aplicación.',
    );
    verificationError.status = 401;
    throw verificationError;
  }
}

async function interviewAccess(applicationId, userId, allowClosed = true) {
  const { rows } = await pool.query(
    `SELECT a.id
     FROM applications a
     JOIN job_offers o ON o.id = a.offer_id
     WHERE a.id = $1 AND a.status = 'accepted'
       AND (a.applicant_id = $2 OR o.publisher_id = $2)
       AND (a.interview_delete_at IS NULL OR a.interview_delete_at > now())
       ${allowClosed ? '' : 'AND a.interview_closed_at IS NULL'}`,
    [applicationId, userId],
  );
  return rows.length > 0;
}

async function deleteExpiredInterviewData() {
  try {
    await pool.query(`
      DELETE FROM applications
      WHERE interview_delete_at IS NOT NULL AND interview_delete_at <= now()
    `);
    await pool.query(
      `DELETE FROM interview_messages WHERE created_at < now() - interval '5 days'`,
    );
  } catch (error) {
    console.error('No se pudieron eliminar datos de entrevistas vencidos:', error);
  }
}

async function notifyUser(userId, title, body, data = {}) {
  if (!firebaseMessaging) return;
  try {
    const { rows } = await pool.query(
      'SELECT token FROM device_tokens WHERE user_id = $1',
      [userId],
    );
    if (rows.length === 0) return;
    const response = await firebaseMessaging.sendEachForMulticast({
      tokens: rows.map((row) => row.token),
      notification: { title, body },
      data: Object.fromEntries(
        Object.entries(data).map(([key, value]) => [key, String(value)]),
      ),
      android: { priority: 'high' },
    });
    const invalidTokens = response.responses
      .map((result, index) => ({ result, token: rows[index].token }))
      .filter(({ result }) =>
        result.error?.code === 'messaging/registration-token-not-registered' ||
        result.error?.code === 'messaging/invalid-registration-token',
      )
      .map(({ token }) => token);
    if (invalidTokens.length > 0) {
      await pool.query('DELETE FROM device_tokens WHERE token = ANY($1::text[])', [invalidTokens]);
    }
  } catch (error) {
    console.error(`No se pudo enviar la notificación a ${userId}:`, error);
  }
}

app.get('/health', async (_request, response) => {
  await pool.query('SELECT 1');
  response.json({ status: 'ok' });
});

app.post('/uploads/images', requireAuth, requireCloudinary, imageUpload.single('image'), async (request, response, next) => {
  try {
    if (!request.file) return sendError(response, 400, 'Selecciona una imagen válida de hasta 20 MB.');
    const imageUrl = await uploadToCloudinary(request.file, `sinchamba/${request.auth.sub}`);
    return response.status(201).json({ imageUrl });
  } catch (error) {
    return next(error);
  }
});

app.post('/auth/register', authLimiter, async (request, response, next) => {
  try {
    const { firstName, lastName, email, identityCard, phone, password } = request.body;
    if (![text(firstName, 80), text(lastName, 80), text(email, 254), text(identityCard, 32), text(phone, 8)].every(Boolean)) {
      return sendError(response, 400, 'Verifica los datos del registro.');
    }
    if (!/^[67]\d{7}$/.test(phone)) {
      return sendError(response, 400, 'El teléfono boliviano no es válido.');
    }
    if (!validPassword(password)) {
      return sendError(response, 400, 'Usa 8 caracteres, mayúscula, minúscula y número en la contraseña.');
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const { rows } = await pool.query(
      `INSERT INTO users
        (first_name, last_name, email, identity_card, phone, password_hash, approval)
       VALUES ($1, $2, $3, $4, $5, $6, 'approved')
       RETURNING ${userColumns}`,
      [firstName.trim(), lastName.trim(), email.trim(), identityCard.trim(), phone, passwordHash],
    );
    return response.status(201).json(issueSession(rows[0]));
  } catch (error) {
    if (error.code === '23505') {
      return sendError(response, 409, 'El correo o carnet ya está registrado.');
    }
    return next(error);
  }
});

app.post('/auth/login', authLimiter, async (request, response, next) => {
  try {
    const { email, password } = request.body;
    const { rows } = await pool.query(
      `SELECT ${userColumns}, password_hash FROM users WHERE email = $1`,
      [email?.trim()],
    );
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password ?? '', user.password_hash))) {
      return sendError(response, 401, 'El correo o la contraseña no coinciden.');
    }
    delete user.password_hash;
    return response.json(issueSession(user));
  } catch (error) {
    return next(error);
  }
});

app.get('/auth/me', requireAuth, async (request, response, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT ${userColumns} FROM users WHERE id = $1`,
      [request.auth.sub],
    );
    if (rows.length === 0) return sendError(response, 401, 'Tu sesión no es válida o expiró.');
    return response.json({ user: rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.patch('/users/me', requireAuth, async (request, response, next) => {
  try {
    const { firstName, lastName, email, phone, bio, experience, age, department, gender, description, cellNumber, webLink, reference, languages, profilePhotoUrl } = request.body;
    
    // Función helper para validar campos opcionales
    const validateOptional = (value, maxLen) => {
      if (value === undefined || value === null || value === '') return true;
      return typeof value === 'string' && value.trim().length <= maxLen;
    };
    
    if (![text(firstName, 80), text(lastName, 80), text(email, 254), text(phone, 8)].every(Boolean) ||
        typeof bio !== 'string' || bio.trim().length > 180 ||
        !validateOptional(description, 1500) ||
        !validateOptional(experience, 1000) ||
        !validateOptional(department, 80) ||
        !validateOptional(gender, 40) ||
        !validateOptional(cellNumber, 20) ||
        !validateOptional(webLink, 255) ||
        !validateOptional(reference, 255) ||
        !validateOptional(languages, 255) ||
        !validateOptional(profilePhotoUrl, 500) ||
        (age !== undefined && age !== null && (!Number.isInteger(age) || age < 14 || age > 100)) ||
        !/^[67]\d{7}$/.test(phone)) {
      return sendError(response, 400, 'Verifica los datos de tu perfil.');
    }
    const { rows } = await pool.query(
      `UPDATE users
       SET first_name = $1, last_name = $2, email = $3, phone = $4, bio = $5,
           experience = COALESCE($6, experience), age = COALESCE($7, age),
           department = COALESCE($8, department), gender = COALESCE($9, gender),
           cell_number = COALESCE($11, cell_number), web_link = COALESCE($12, web_link),
           reference = COALESCE($13, reference), languages = COALESCE($14, languages),
           profile_photo_url = COALESCE($15, profile_photo_url),
           updated_at = now()
       WHERE id = $10
       RETURNING ${userColumns}`,
      [
        firstName.trim(), lastName.trim(), email.trim(), phone, bio.trim(),
        experience ? experience.trim() : null, age, department ? department.trim() : null, gender ? gender.trim() : null, request.auth.sub,
        cellNumber ? cellNumber.trim() : null, webLink ? webLink.trim() : null, reference ? reference.trim() : null, languages ? languages.trim() : null, profilePhotoUrl ? profilePhotoUrl.trim() : null,
      ],
    );
    if (description !== undefined) {
      await pool.query(
        `INSERT INTO user_profile_details (user_id, description)
         VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE
         SET description = EXCLUDED.description, updated_at = now()`,
        [request.auth.sub, description ? description.trim() : ''],
      );
      const refreshed = await pool.query(
        `SELECT ${userColumns} FROM users WHERE id = $1`,
        [request.auth.sub],
      );
      return response.json({ user: refreshed.rows[0] });
    }
    return response.json({ user: rows[0] });
  } catch (error) {
    if (error.code === '23505') {
      return sendError(response, 409, 'Ese correo ya está registrado.');
    }
    return next(error);
  }
});

app.put('/users/me/device-token', requireAuth, async (request, response, next) => {
  try {
    const { token } = request.body;
    if (typeof token !== 'string' || token.length < 20 || token.length > 4096) {
      return sendError(response, 400, 'El token de notificaciones no es válido.');
    }
    await pool.query(
      `INSERT INTO device_tokens (user_id, token)
       VALUES ($1, $2)
       ON CONFLICT (token) DO UPDATE
       SET user_id = EXCLUDED.user_id, updated_at = now()`,
      [request.auth.sub, token],
    );
    return response.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

app.get('/users/:userId/profile', requireAuth, async (request, response, next) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(request.params.userId)) {
      return sendError(response, 404, 'Perfil no encontrado.');
    }
    const { rows } = await pool.query(
      `SELECT id, first_name AS "firstName", last_name AS "lastName", phone, bio,
         experience, age, department, gender,
         cell_number AS "cellNumber",
         web_link AS "webLink",
         reference,
         languages,
         profile_photo_url AS "profilePhotoUrl",
         COALESCE((SELECT description FROM user_profile_details
           WHERE user_id = users.id), '') AS description,
         COALESCE((SELECT json_agg(image_url ORDER BY sort_order)
           FROM user_photos WHERE user_id = users.id), '[]'::json) AS "photoUrls"
       FROM users WHERE id = $1`,
      [request.params.userId],
    );
    if (rows.length === 0) return sendError(response, 404, 'Perfil no encontrado.');
    return response.json({ user: rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.post('/users/me/password', authLimiter, requireAuth, async (request, response, next) => {
  try {
    const { currentPassword, newPassword } = request.body;
    if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
      return sendError(response, 400, 'Ingresa tu contraseña actual.');
    }
    if (!validPassword(newPassword)) {
      return sendError(response, 400, 'La nueva contraseña debe tener 8 caracteres, mayúscula, minúscula y número.');
    }
    const { rows } = await pool.query(
      'SELECT password_hash FROM users WHERE id = $1',
      [request.auth.sub],
    );
    if (rows.length === 0) return sendError(response, 401, 'Tu sesión no es válida o expiró.');
    if (!await bcrypt.compare(currentPassword, rows[0].password_hash)) {
      return sendError(response, 403, 'La contraseña actual es incorrecta.');
    }
    if (currentPassword === newPassword) {
      return sendError(response, 400, 'La nueva contraseña debe ser diferente a la actual.');
    }
    await pool.query(
      'UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2',
      [await bcrypt.hash(newPassword, 12), request.auth.sub],
    );
    return response.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

app.put('/users/me/photos', requireAuth, async (request, response, next) => {
  try {
    const { imageUrls } = request.body;
    if (!validImageUrls(imageUrls, 5)) {
      return sendError(response, 400, 'Puedes guardar hasta cinco imágenes válidas.');
    }
    await replaceImages('user_photos', 'user_id', request.auth.sub, imageUrls);
    const { rows } = await pool.query(
      `SELECT ${userColumns} FROM users WHERE id = $1`,
      [request.auth.sub],
    );
    return response.json({ user: rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get('/users/:userId/offers', requireAuth, async (request, response, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT o.id, o.position, o.company, o.category, o.job_type AS "jobType", o.salary, o.description, o.requirements,
        o.address, o.latitude, o.longitude,
        o.whatsapp_number AS "whatsappNumber", o.whatsapp_message AS "whatsappMessage",
        (SELECT image_url FROM job_offer_images
         WHERE offer_id = o.id ORDER BY sort_order LIMIT 1) AS "imageUrl"
      FROM job_offers o
      WHERE o.publisher_id = $1 AND o.is_active = true
      ORDER BY o.created_at DESC
    `, [request.params.userId]);
    return response.json({ offers: rows });
  } catch (error) {
    return next(error);
  }
});

app.get('/offers', async (_request, response, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT o.id, o.position, o.company, o.category, o.job_type AS "jobType", o.salary, o.description, o.requirements,
        o.address, o.latitude, o.longitude,
        o.whatsapp_number AS "whatsappNumber", o.whatsapp_message AS "whatsappMessage",
        (SELECT image_url FROM job_offer_images
         WHERE offer_id = o.id ORDER BY sort_order LIMIT 1) AS "imageUrl",
        ${publisherJson} AS publisher
      FROM job_offers o
      WHERE o.is_active = true
      ORDER BY o.created_at DESC
    `);
    return response.json({ offers: rows });
  } catch (error) {
    return next(error);
  }
});

app.get('/offers/mine', requireAuth, async (request, response, next) => {
  try {
    const { rows } = await pool.query(`
      SELECT o.id, o.position, o.company, o.category, o.job_type AS "jobType", o.salary, o.description, o.requirements,
        o.address, o.latitude, o.longitude,
        o.whatsapp_number AS "whatsappNumber", o.whatsapp_message AS "whatsappMessage",
        (SELECT image_url FROM job_offer_images
         WHERE offer_id = o.id ORDER BY sort_order LIMIT 1) AS "imageUrl"
      FROM job_offers o
      WHERE o.publisher_id = $1
      ORDER BY o.created_at DESC
    `, [request.auth.sub]);
    return response.json({ offers: rows });
  } catch (error) {
    return next(error);
  }
});

app.post('/offers', requireAuth, async (request, response, next) => {
  try {
    const { company, position, category = 'OTROS', description, requirements, address, latitude, longitude } = request.body;
    if (![text(company, 120), text(position, 120), text(description, 2000), text(requirements, 2000), text(address, 300)].every(Boolean)) {
      return sendError(response, 400, 'Completa correctamente los datos de la oferta.');
    }
    if (!validCategory(category)) {
      return sendError(response, 400, 'Selecciona una categoría válida.');
    }
    const parsedLatitude = Number(latitude);
    const parsedLongitude = Number(longitude);
    if (!Number.isFinite(parsedLatitude) || !Number.isFinite(parsedLongitude) || parsedLatitude < -90 || parsedLatitude > 90 || parsedLongitude < -180 || parsedLongitude > 180) {
      return sendError(response, 400, 'La ubicación de la oferta no es válida.');
    }
    const whatsapp = parseWhatsapp(request.body);
    if (!whatsapp) {
      return sendError(response, 400, 'Verifica el número y el mensaje de WhatsApp.');
    }
    const extras = parseJobExtras(request.body);
    if (!extras) {
      return sendError(response, 400, 'Verifica el tipo de trabajo y el pago ofrecido.');
    }
    const { rows } = await pool.query(
      `INSERT INTO job_offers
        (publisher_id, company, position, category, description, requirements, address, latitude, longitude,
         whatsapp_number, whatsapp_message, job_type, salary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id, position, company, category, job_type AS "jobType", salary, description, requirements, address,
         latitude, longitude, whatsapp_number AS "whatsappNumber",
         whatsapp_message AS "whatsappMessage", NULL::text AS "imageUrl"`,
      [request.auth.sub, company.trim(), position.trim(), category, description.trim(), requirements.trim(), address.trim(), parsedLatitude, parsedLongitude, whatsapp.number, whatsapp.message, extras.jobType, extras.salary],
    );
    return response.status(201).json({ offer: rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.patch('/offers/:offerId', requireAuth, async (request, response, next) => {
  try {
    const { company, position, category = 'OTROS', description, requirements, address, latitude, longitude } = request.body;
    if (![text(company, 120), text(position, 120), text(description, 2000), text(requirements, 2000), text(address, 300)].every(Boolean)) {
      return sendError(response, 400, 'Completa correctamente los datos de la oferta.');
    }
    if (!validCategory(category)) {
      return sendError(response, 400, 'Selecciona una categoría válida.');
    }
    const parsedLatitude = Number(latitude);
    const parsedLongitude = Number(longitude);
    if (!Number.isFinite(parsedLatitude) || !Number.isFinite(parsedLongitude) || parsedLatitude < -90 || parsedLatitude > 90 || parsedLongitude < -180 || parsedLongitude > 180) {
      return sendError(response, 400, 'La ubicación de la oferta no es válida.');
    }
    const whatsapp = parseWhatsapp(request.body);
    if (!whatsapp) {
      return sendError(response, 400, 'Verifica el número y el mensaje de WhatsApp.');
    }
    const extras = parseJobExtras(request.body);
    if (!extras) {
      return sendError(response, 400, 'Verifica el tipo de trabajo y el pago ofrecido.');
    }
    const { rows } = await pool.query(
      `UPDATE job_offers
       SET company = $1, position = $2, category = $3, description = $4, requirements = $5,
           address = $6, latitude = $7, longitude = $8, whatsapp_number = $11,
           whatsapp_message = $12, job_type = $13, salary = $14, updated_at = now()
       WHERE id = $9 AND publisher_id = $10
       RETURNING id, position, company, category, job_type AS "jobType", salary, description, requirements, address,
         latitude, longitude, whatsapp_number AS "whatsappNumber",
         whatsapp_message AS "whatsappMessage",
         (SELECT image_url FROM job_offer_images
          WHERE offer_id = job_offers.id ORDER BY sort_order LIMIT 1) AS "imageUrl"`,
      [company.trim(), position.trim(), category, description.trim(), requirements.trim(), address.trim(), parsedLatitude, parsedLongitude, request.params.offerId, request.auth.sub, whatsapp.number, whatsapp.message, extras.jobType, extras.salary],
    );
    if (rows.length === 0) return sendError(response, 404, 'No puedes editar esta oferta.');
    return response.json({ offer: rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.put('/offers/:offerId/images', requireAuth, async (request, response, next) => {
  try {
    const { imageUrls } = request.body;
    if (!validImageUrls(imageUrls, 5)) {
      return sendError(response, 400, 'Puedes guardar hasta cinco imágenes válidas.');
    }
    const owner = await pool.query(
      'SELECT id FROM job_offers WHERE id = $1 AND publisher_id = $2',
      [request.params.offerId, request.auth.sub],
    );
    if (owner.rowCount === 0) return sendError(response, 404, 'No puedes editar las imágenes de esta oferta.');
    await replaceImages('job_offer_images', 'offer_id', request.params.offerId, imageUrls);
    const { rows } = await pool.query(
      `SELECT o.id, o.position, o.company, o.category, o.job_type AS "jobType", o.salary, o.description, o.requirements,
        o.address, o.latitude, o.longitude,
        o.whatsapp_number AS "whatsappNumber", o.whatsapp_message AS "whatsappMessage",
        (SELECT image_url FROM job_offer_images
         WHERE offer_id = o.id ORDER BY sort_order LIMIT 1) AS "imageUrl"
       FROM job_offers o WHERE o.id = $1`,
      [request.params.offerId],
    );
    return response.json({ offer: rows[0] });
  } catch (error) {
    return next(error);
  }
});

const publisherJson = `(
  SELECT json_build_object(
    'id', p.id, 'firstName', p.first_name, 'lastName', p.last_name,
    'bio', p.bio, 'experience', p.experience, 'department', p.department,
    'description', COALESCE((SELECT description FROM user_profile_details
                             WHERE user_id = p.id), ''),
    'gender', p.gender,
    'photoUrl', (SELECT image_url FROM user_photos
                 WHERE user_id = p.id ORDER BY sort_order LIMIT 1)
  )
  FROM users p WHERE p.id = o.publisher_id
)`;

const offerJson = `json_build_object(
  'id', o.id, 'position', o.position, 'company', o.company,
  'category', o.category, 'jobType', o.job_type, 'salary', o.salary,
  'description', o.description, 'requirements', o.requirements,
  'address', o.address, 'latitude', o.latitude, 'longitude', o.longitude,
  'whatsappNumber', o.whatsapp_number, 'whatsappMessage', o.whatsapp_message,
  'imageUrl', (SELECT image_url FROM job_offer_images
               WHERE offer_id = o.id ORDER BY sort_order LIMIT 1),
  'publisher', ${publisherJson}
)`;

const applicantJson = `json_build_object(
  'id', u.id, 'firstName', u.first_name, 'lastName', u.last_name, 'email', u.email,
  'phone', u.phone, 'bio', u.bio, 'experience', u.experience, 'age', u.age,
  'department', u.department, 'gender', u.gender,
  'description', COALESCE((SELECT description FROM user_profile_details
                           WHERE user_id = u.id), ''),
  'photoUrls', COALESCE((SELECT json_agg(image_url ORDER BY sort_order)
    FROM user_photos WHERE user_id = u.id), '[]'::json)
)`;

app.post('/offers/:offerId/applications', requireAuth, async (request, response, next) => {
  try {
    const offer = await pool.query(
      'SELECT publisher_id FROM job_offers WHERE id = $1 AND is_active = true',
      [request.params.offerId],
    );
    if (offer.rowCount === 0) return sendError(response, 404, 'La oferta no está disponible.');
    if (offer.rows[0].publisher_id === request.auth.sub) {
      return sendError(response, 400, 'No puedes postularte a tu propia oferta.');
    }
    const { rows } = await pool.query(
      `INSERT INTO applications (offer_id, applicant_id)
       VALUES ($1, $2)
       RETURNING id, status`,
      [request.params.offerId, request.auth.sub],
    );
    return response.status(201).json({ application: rows[0] });
  } catch (error) {
    if (error.code === '23505') {
      return sendError(response, 409, 'Ya te postulaste a esta oferta.');
    }
    return next(error);
  }
});

app.get('/applications', requireAuth, async (request, response, next) => {
  try {
    await deleteExpiredInterviewData();
    const received = request.query.scope === 'received';
    const { rows } = await pool.query(
      `SELECT a.id, a.status, a.created_at AS "createdAt",
        a.interview_closed_at AS "interviewClosedAt",
        a.interview_delete_at AS "interviewDeleteAt",
        ${offerJson} AS offer,
        ${received ? `${applicantJson} AS applicant` : 'NULL::json AS applicant'}
       FROM applications a
       JOIN job_offers o ON o.id = a.offer_id
       JOIN users u ON u.id = a.applicant_id
       WHERE ${received ? 'o.publisher_id' : 'a.applicant_id'} = $1
       ORDER BY a.created_at DESC`,
      [request.auth.sub],
    );
    return response.json({ applications: rows, received });
  } catch (error) {
    return next(error);
  }
});

app.patch('/applications/:applicationId/status', requireAuth, async (request, response, next) => {
  try {
    const { status } = request.body;
    if (!['accepted', 'rejected'].includes(status)) {
      return sendError(response, 400, 'Selecciona una decisión válida.');
    }
    const { rows } = await pool.query(
      `UPDATE applications a
       SET status = $1, updated_at = now()
       FROM job_offers o
       WHERE a.id = $2 AND a.offer_id = o.id AND o.publisher_id = $3
       RETURNING a.id, a.status, a.applicant_id, o.position, o.company`,
      [status, request.params.applicationId, request.auth.sub],
    );
    if (rows.length === 0) return sendError(response, 404, 'No puedes modificar esta postulación.');
    const label = status === 'accepted' ? 'aceptada' : 'rechazada';
    await notifyUser(
      rows[0].applicant_id,
      `Postulación ${label}`,
      `Tu postulación para ${rows[0].position} en ${rows[0].company} fue ${label}.`,
      { type: 'application_status', applicationId: rows[0].id, status },
    );
    return response.json({ application: rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.get('/applications/:applicationId/messages', requireAuth, async (request, response, next) => {
  try {
    if (!await interviewAccess(request.params.applicationId, request.auth.sub)) {
      return sendError(response, 403, 'El chat ya no está disponible.');
    }
    await deleteExpiredInterviewData();
    const { rows } = await pool.query(
      `SELECT id, sender_id AS "senderId", body, created_at AS "createdAt"
       FROM interview_messages
       WHERE application_id = $1
       ORDER BY created_at ASC`,
      [request.params.applicationId],
    );
    return response.json({ messages: rows });
  } catch (error) {
    return next(error);
  }
});

app.post('/applications/:applicationId/messages', requireAuth, async (request, response, next) => {
  try {
    if (!await interviewAccess(request.params.applicationId, request.auth.sub, false)) {
      return sendError(response, 403, 'Esta entrevista fue cerrada y ya no admite mensajes.');
    }
    if (!text(request.body.body, 1000)) {
      return sendError(response, 400, 'Escribe un mensaje de hasta 1000 caracteres.');
    }
    const { rows } = await pool.query(
      `INSERT INTO interview_messages (application_id, sender_id, body)
       VALUES ($1, $2, $3)
       RETURNING id, sender_id AS "senderId", body, created_at AS "createdAt"`,
      [request.params.applicationId, request.auth.sub, request.body.body.trim()],
    );
    const recipient = await pool.query(
      `SELECT CASE
         WHEN a.applicant_id = $2 THEN o.publisher_id
         ELSE a.applicant_id
       END AS user_id
       FROM applications a
       JOIN job_offers o ON o.id = a.offer_id
       WHERE a.id = $1`,
      [request.params.applicationId, request.auth.sub],
    );
    if (recipient.rowCount > 0) {
      await notifyUser(
        recipient.rows[0].user_id,
        'Nuevo mensaje de entrevista',
        request.body.body.trim(),
        { type: 'interview_message', applicationId: request.params.applicationId },
      );
    }
    return response.status(201).json({ message: rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.delete('/applications/:applicationId', requireAuth, async (request, response, next) => {
  try {
    const result = await pool.query(
      `DELETE FROM applications
       WHERE id = $1 AND applicant_id = $2 AND status = 'rejected'`,
      [request.params.applicationId, request.auth.sub],
    );
    if (result.rowCount === 0) {
      return sendError(response, 404, 'Solo puedes eliminar tus postulaciones rechazadas.');
    }
    return response.status(204).end();
  } catch (error) {
    return next(error);
  }
});

app.post('/applications/:applicationId/close-interview', requireAuth, async (request, response, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE applications a
       SET interview_closed_at = now(), interview_delete_at = now() + interval '24 hours',
           updated_at = now()
       FROM job_offers o
       WHERE a.id = $1 AND a.offer_id = o.id AND o.publisher_id = $2
         AND a.status = 'accepted' AND a.interview_closed_at IS NULL
       RETURNING a.id, a.applicant_id,
         a.interview_closed_at AS "interviewClosedAt",
         a.interview_delete_at AS "interviewDeleteAt"`,
      [request.params.applicationId, request.auth.sub],
    );
    if (rows.length === 0) {
      return sendError(response, 404, 'No puedes finalizar esta entrevista.');
    }
    const notice = 'El proveedor eliminó tu entrevista. El chat se borrará en 24 horas.';
    await pool.query(
      `INSERT INTO interview_messages (application_id, sender_id, body)
       VALUES ($1, $2, $3)`,
      [request.params.applicationId, request.auth.sub, notice],
    );
    await notifyUser(
      rows[0].applicant_id,
      'Entrevista finalizada',
      notice,
      { type: 'interview_closed', applicationId: request.params.applicationId },
    );
    return response.json({ application: rows[0] });
  } catch (error) {
    return next(error);
  }
});

app.post('/auth/google', authLimiter, async (request, response, next) => {
  try {
    const profile = await googleProfile(request.body.idToken);
    const { rows } = await pool.query(
      `SELECT ${userColumns} FROM users WHERE google_sub = $1 OR email = $2 LIMIT 1`,
      [profile.sub, profile.email],
    );
    const user = rows[0];
    if (!user) return sendError(response, 404, 'Completa tu registro para continuar con Google.');
    if (!user.google_sub) {
      await pool.query('UPDATE users SET google_sub = $1, updated_at = now() WHERE id = $2', [profile.sub, user.id]);
    }
    return response.json(issueSession(user));
  } catch (error) {
    return next(error);
  }
});

app.post('/auth/google/register', authLimiter, async (request, response, next) => {
  try {
    const profile = await googleProfile(request.body.idToken);
    const { firstName, lastName, identityCard, phone } = request.body;
    if (![text(firstName, 80), text(lastName, 80), text(identityCard, 32), text(phone, 8)].every(Boolean) ||
        !/^[67]\d{7}$/.test(phone)) {
      return sendError(response, 400, 'Verifica los datos del registro.');
    }
    const passwordHash = await bcrypt.hash(crypto.randomUUID(), 12);
    const { rows } = await pool.query(
      `INSERT INTO users
        (first_name, last_name, email, identity_card, phone, password_hash, google_sub, approval)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'approved')
       RETURNING ${userColumns}`,
      [firstName.trim(), lastName.trim(), profile.email, identityCard.trim(), phone, passwordHash, profile.sub],
    );
    return response.status(201).json(issueSession(rows[0]));
  } catch (error) {
    if (error.code === '23505') {
      return sendError(response, 409, 'El correo o carnet ya está registrado.');
    }
    return next(error);
  }
});

app.use((error, _request, response, _next) => {
  console.error(error);
  if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
    return sendError(response, 413, 'La imagen supera el límite de 20 MB.');
  }
  if (error instanceof multer.MulterError) {
    return sendError(response, 400, 'No se pudo procesar la imagen seleccionada.');
  }
  if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
    return sendError(response, error.status, error.message);
  }
  sendError(response, 500, 'Ocurrió un error interno en el servidor.');
});

async function startServer() {
  await ensureDatabaseSchema();
  app.listen(PORT, () => console.log(`SinChamba API listening on port ${PORT}`));
  deleteExpiredInterviewData();
  setInterval(deleteExpiredInterviewData, 6 * 60 * 60 * 1000).unref();
}

startServer().catch((error) => {
  console.error('No se pudo preparar la base de datos.', error);
  process.exit(1);
});