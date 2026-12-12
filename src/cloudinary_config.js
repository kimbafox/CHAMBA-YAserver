export function configureCloudinary(cloudinary) {
  const { CLOUDINARY_URL, CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;

  if (CLOUDINARY_URL) {
    let config;
    try {
      config = cloudinary.config(true);
    } catch {
      throw new Error('CLOUDINARY_URL no tiene un formato válido.');
    }
    if (!config.cloud_name || !config.api_key || !config.api_secret) {
      throw new Error('CLOUDINARY_URL debe incluir cloud name, API key y API secret.');
    }
    return true;
  }

  const values = [CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET];
  if (values.every((value) => !value)) return false;
  if (!values.every(Boolean)) {
    throw new Error('La configuración de Cloudinary requiere cloud name, API key y API secret.');
  }
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
  });
  return true;
}
