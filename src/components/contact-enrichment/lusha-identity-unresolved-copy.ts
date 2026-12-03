// Copy: Lusha no identificó a la persona (AGENT2A, dueña 02-12).
/**
 * Dueña 02-12 — Lusha no logró identificar a la persona antes de buscar sus números (contacto
 * que no nació en Lusha). Módulo PURO: lo usan la ficha del candidato y la del contacto oficial. No se pidieron teléfonos. Se dice si la búsqueda de identidad pudo
 * costar (1 crédito) o no llegó a emitirse (`lusha_identity_unresolvable`: no había dato con
 * qué buscar), sin afirmar nada sobre si la persona tiene teléfono.
 */
export function getLushaIdentityUnresolvedCopy(reason: string | null): string {
  switch (reason) {
    case 'lusha_identity_unresolvable':
      return 'No pudimos identificar a esta persona en Lusha: no tiene LinkedIn, correo ni nombre y empresa con qué buscarla. No se consumieron créditos.';
    case 'lusha_identity_ambiguous':
      return 'Lusha encontró a varias personas con esos datos y no podemos saber cuál es. No se buscaron números; la búsqueda pudo consumir 1 crédito.';
    case 'lusha_identity_not_found':
      return 'Lusha no encontró a esta persona con su LinkedIn, correo o nombre y empresa. No se buscaron números; la búsqueda pudo consumir 1 crédito.';
    default:
      return 'No pudimos identificar a esta persona en Lusha, así que no se buscaron números. Intenta más tarde.';
  }
}
