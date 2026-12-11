/**
 * service-subdomain.ts — un subdominio de SERVICIO no es otra empresa.
 *
 * FEEDBACK 11-12 (México · The Home Depot): Lusha trajo el dominio de la página de
 * empleos, `carreras.homedepot.com.mx`. SellUp buscó ese dominio exacto en HubSpot, no
 * encontró la ficha (`homedepot.com.mx`, de un vendedor activo, trabajada hace 15 días)
 * y la empresa entró como nueva.
 *
 * Aquí se quita la PRIMERA etiqueta cuando es de servicio (empleos, tienda, blog,
 * inversionistas, idioma/país…) y lo que queda sigue siendo un dominio registrable
 * propio. Nunca deja un sufijo público (`blog.com.mx` se queda como está) ni convierte
 * una página en una plataforma compartida en el dominio de la plataforma.
 *
 * Puro: sin red, sin env.
 */

import { isSharedPlatformHost } from './shared-hosts';

/** Etiquetas que nombran un SERVICIO de la empresa, no a otra empresa. */
const SERVICE_SUBDOMAIN_LABELS: ReadonlySet<string> = new Set([
  // Empleo
  'carreras', 'carrera', 'careers', 'career', 'empleos', 'empleo', 'jobs', 'job', 'trabajos',
  'trabajo', 'trabajaconnosotros', 'talento', 'talent', 'reclutamiento', 'vacantes', 'rrhh',
  // Comercio y contenido
  'tienda', 'tiendaonline', 'shop', 'store', 'ecommerce', 'blog', 'blogs', 'news', 'noticias',
  'prensa', 'press', 'info',
  // Corporativo e inversionistas
  'corporativo', 'corporate', 'corp', 'investors', 'inversionistas', 'ir', 'about', 'nosotros',
  // Variantes de la web
  'web', 'site', 'portal', 'home', 'm', 'mobile',
  // Idioma o país
  'en', 'es', 'pt', 'br', 'mx', 'co', 'cl', 'pe', 'ar', 'us', 'ec', 'uy', 'py', 'bo', 'gt', 'cr',
  'pa', 'hn', 'sv', 'ni', 'do', 've', 'latam',
]);

/** Segundo nivel genérico bajo un dominio de país («com.mx», «org.co»…). */
const GENERIC_SECOND_LEVEL: ReadonlySet<string> = new Set([
  'com', 'org', 'net', 'edu', 'gob', 'gov', 'int', 'mil', 'co', 'ac', 'nom', 'info',
]);

/** ¿`host` es sólo un sufijo público (`com.mx`, `co.uk`) o un TLD? */
function isPublicSuffixOnly(parts: readonly string[]): boolean {
  if (parts.length < 2) return true;
  if (parts.length === 2) {
    const [second, tld] = parts;
    return tld.length === 2 && GENERIC_SECOND_LEVEL.has(second);
  }
  return false;
}

/**
 * Quita UNA etiqueta de servicio al principio del host, si lo que queda sigue siendo
 * el dominio propio de una empresa. Si no, devuelve el host tal cual.
 *
 * @example
 * stripServiceSubdomain('carreras.homedepot.com.mx') → 'homedepot.com.mx'
 * stripServiceSubdomain('mx.kidzania.com')           → 'kidzania.com'
 * stripServiceSubdomain('blog.com.mx')               → 'blog.com.mx'
 * stripServiceSubdomain('shop.wixsite.com')          → 'shop.wixsite.com'
 * stripServiceSubdomain('mail.google.com')           → 'mail.google.com'
 */
export function stripServiceSubdomain(host: string): string {
  const parts = host.split('.');
  if (parts.length < 3) return host;
  const [first, ...rest] = parts;
  if (!SERVICE_SUBDOMAIN_LABELS.has(first.toLowerCase())) return host;
  if (isPublicSuffixOnly(rest)) return host;
  const remainder = rest.join('.');
  if (isSharedPlatformHost(remainder)) return host;
  return remainder;
}
