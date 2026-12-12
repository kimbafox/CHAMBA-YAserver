import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { v2 as cloudinary } from 'cloudinary';
import { configureCloudinary } from '../src/cloudinary_config.js';

const keys = ['CLOUDINARY_URL', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'];
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
  cloudinary.config(true);
});

function setEnv(values) {
  for (const key of keys) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
}

test('habilita la URL y le da prioridad sobre las variables separadas', () => {
  setEnv({
    CLOUDINARY_URL: 'cloudinary://test-key:test-secret@test-cloud',
    CLOUDINARY_CLOUD_NAME: 'other-cloud',
    CLOUDINARY_API_KEY: 'other-key',
    CLOUDINARY_API_SECRET: 'other-secret',
  });
  assert.equal(configureCloudinary(cloudinary), true);
  assert.equal(cloudinary.config().cloud_name, 'test-cloud');
  assert.equal(cloudinary.config().api_key, 'test-key');
});

test('permite configurar las tres variables separadas', () => {
  setEnv({ CLOUDINARY_CLOUD_NAME: 'test-cloud', CLOUDINARY_API_KEY: 'test-key', CLOUDINARY_API_SECRET: 'test-secret' });
  assert.equal(configureCloudinary(cloudinary), true);
  assert.equal(cloudinary.config().cloud_name, 'test-cloud');
});

test('rechaza configuración incompleta o URL inválida sin revelar credenciales', () => {
  setEnv({ CLOUDINARY_URL: 'https://test-key:test-secret@test-cloud' });
  assert.throws(() => configureCloudinary(cloudinary), /^Error: CLOUDINARY_URL no tiene un formato válido\.$/);
  setEnv({ CLOUDINARY_URL: 'cloudinary://test-key@test-cloud' });
  assert.throws(() => configureCloudinary(cloudinary), /debe incluir/);
  setEnv({ CLOUDINARY_API_KEY: 'test-key' });
  assert.throws(() => configureCloudinary(cloudinary), /requiere cloud name/);
  setEnv({});
  assert.equal(configureCloudinary(cloudinary), false);
});
