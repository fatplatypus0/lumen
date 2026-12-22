/**
 * Sign-in and guard messages in the language the browser asked for (the client sends
 * `x-lumen-lang` on every API call). Unknown language or untranslated text → English.
 * Keys are the English strings themselves, so call sites keep reading naturally.
 */
const ES: Record<string, string> = {
  'No password is set yet. Add LUMEN_PASSWORD in Vercel, then redeploy.': 'Aún no hay contraseña. Añade LUMEN_PASSWORD en Vercel y vuelve a desplegar.',
  'Too many wrong attempts. Wait 10 minutes and try again.': 'Demasiados intentos fallidos. Espera 10 minutos e inténtalo de nuevo.',
  'That password isn’t right.': 'Esa contraseña no es correcta.',
  'Lumen is locked: set LUMEN_PASSWORD in your Vercel project (Settings → Environment Variables), then redeploy.':
    'Lumen está bloqueado: define LUMEN_PASSWORD en tu proyecto de Vercel (Settings → Environment Variables) y vuelve a desplegar.',
  'Please sign in.': 'Inicia sesión para continuar.',
  'Blocked a cross-origin request.': 'Se bloqueó una solicitud de otro origen.',
  'Too many requests in the last minute — pause a moment, then try again.': 'Demasiadas solicitudes en el último minuto — haz una pausa e inténtalo de nuevo.',
  'This browser isn’t subscribed for reminders yet.': 'Este navegador no está suscrito a los recordatorios aún.',
  'The push service rejected the test — re-check the subscription.': 'El servicio de push rechazó la prueba — revisa la suscripción.',
  'File too large (max 200 MB).': 'Archivo demasiado grande (máx. 200 MB).',
  'Not found.': 'No encontrado.',
  'The upload was incomplete or malformed.': 'La carga estaba incompleta o no era válida.',
  'File too large': 'Archivo demasiado grande',
  'Too many parts': 'Demasiadas partes',
  'Too many files': 'Demasiados archivos',
  'Field name too long': 'Nombre de campo demasiado largo',
  'Field value too long': 'Valor de campo demasiado largo',
  'Too many fields': 'Demasiados campos',
  'Unexpected file field': 'Campo de archivo inesperado',
  'Field name missing': 'Falta el nombre del campo',
  'Field name nesting too deep': 'Anidamiento de nombre de campo demasiado profundo',
  'Field name array index too large': 'Índice de matriz de nombre de campo demasiado grande',
  'File stream was destroyed': 'El flujo del archivo se destruyó',
  'Invalid field name': 'Nombre de campo no válido',
};

export function pick(req: { headers?: Record<string, unknown> }, en: string): string {
  return req.headers?.['x-lumen-lang'] === 'es' && ES[en] ? ES[en] : en;
}
