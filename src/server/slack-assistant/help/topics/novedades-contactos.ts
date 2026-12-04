// Guía de uso — Novedades de contactos (dic. 2026): búsqueda extendida, «Revelar correo»,
// «Traer de HubSpot», «Buscar más números» y las verificaciones del contacto aprobado.
// Escrito desde el código (#887, #891, #905, #950–#958, #964); cada «etiqueta» está vigilada por la prueba.
import type { HelpTopic } from '../types';

const CONTACTS_SIDEBAR = 'src/components/layout/sidebar-nav.ts';
const EXTENDED_SEARCH_CORE = 'src/modules/contact-enrichment/apollo-extended-search-core.ts';
const EXTENDED_SEARCH_HOST = 'src/components/contact-enrichment/extended-search/extended-search-host.tsx';
const EXTENDED_SEARCH_CONTROL = 'src/components/contact-enrichment/extended-search/extended-search-control.tsx';
const IDENTITY_COMPLETION_CORE = 'src/modules/contact-enrichment/candidate-identity-completion-core.ts';
const LINKEDIN_SEARCH = 'src/components/contact-enrichment/contact-enrichment-linkedin-search.tsx';
const SEARCH_MODES = 'src/components/contact-enrichment/search-mode-options.tsx';
const CANDIDATES_TABLE = 'src/components/contact-enrichment/contact-candidates-data-table-client.tsx';
const EMAIL_CHECK_VIEW = 'src/modules/contact-enrichment/official-contact-email-check-view.ts';
const EMAIL_CHECK_PANEL = 'src/components/contacts/official-contact-email-check-panel.tsx';
const AI_VERIFY_BUTTON = 'src/components/contact-enrichment/candidate-employment-ai-verify-button.tsx';

export const NOVEDADES_CONTACTOS_TOPICS: readonly HelpTopic[] = [
  {
    key: 'busqueda-extendida',
    titulo: 'Búsqueda extendida de correos y teléfonos (fuentes adicionales de Apollo)',
    palabrasClave: ['busqueda extendida', 'waterfall', 'fuentes adicionales', 'no encontro el correo', 'no encontro el telefono', 'mas fuentes', 'apollo waterfall'],
    roles: 'todos',
    ruta: '/contacts?tab=candidates',
    requiere: ['ENABLE_APOLLO_EXTENDED_SEARCH'],
    contenido: [
      '*Para qué:* cuando Apollo y Lusha no encontraron el correo o el teléfono de un contacto, SellUp puede buscarlo en fuentes adicionales de Apollo.',
      '*Activarla (una vez):* menú de SellUp (arriba a la izquierda) → «Búsqueda extendida» → lee el costo en el modal → «Activar». Se apaga igual, con «Desactivar».',
      '*Usarla:* en la ficha del contacto, debajo del dato que falta, aparece «Búsqueda extendida de correo» o «Búsqueda extendida de teléfono» (sólo cuando ya no queda otra forma de buscarlo). Sólo se busca cuando tú lo pides.',
      '*Mientras busca:* tarda unos minutos y corre en segundo plano; puedes cerrar la ficha. Te avisamos en SellUp (aviso emergente y campanita) y por Slack, encuentre o no el dato.',
      '*Resultado:* el dato queda como «Por revisar · búsqueda extendida»: «Guardar» o «Descartar». Lo guardado sigue el flujo de siempre hacia HubSpot.',
      '*Costo:* créditos de Apollo de tu presupuesto individual: correo de 1 a 5 (normalmente 1), teléfono de 8 a 14.',
    ].join('\n'),
    limites: 'Algunas fuentes cobran aunque no encuentren nada. Si no te quedan créditos de Apollo en tu presupuesto, no se lanza. Necesita LinkedIn, o nombre y dominio, de la persona. Si Apollo responde que el waterfall no está configurado, lo resuelve un admin.',
    etiquetas: [
      { texto: 'Búsqueda extendida', archivo: EXTENDED_SEARCH_CORE },
      { texto: 'Activar', archivo: EXTENDED_SEARCH_HOST },
      { texto: 'Desactivar', archivo: EXTENDED_SEARCH_HOST },
      { texto: 'Búsqueda extendida de correo', archivo: EXTENDED_SEARCH_CORE },
      { texto: 'Búsqueda extendida de teléfono', archivo: EXTENDED_SEARCH_CORE },
      { texto: 'Por revisar · búsqueda extendida', archivo: EXTENDED_SEARCH_CONTROL },
      { texto: 'Guardar', archivo: EXTENDED_SEARCH_CONTROL },
      { texto: 'Descartar', archivo: EXTENDED_SEARCH_CONTROL },
    ],
  },
  {
    key: 'revelar-correo',
    titulo: 'Conseguir el correo de un contacto que sólo tiene LinkedIn',
    palabrasClave: ['revelar correo', 'correo', 'email', 'sin correo', 'conseguir correo', 'falta el correo'],
    roles: 'todos',
    ruta: '/contacts?tab=candidates',
    contenido: [
      '*Dónde:* en la ficha de un candidato de Contactos › «Por revisar» (o de un contacto aprobado) que tiene LinkedIn y no tiene correo: «Revelar correo», en el campo Email.',
      '*Qué hace:* busca a la persona en Apollo por su LinkedIn (1 crédito) y, si Apollo no trae el correo, en Lusha. Vale para cualquier origen (Apollo, Lusha, HubSpot). No revela teléfonos.',
      '*Resultados posibles:* correo encontrado y guardado; *no la encontramos* (ningún proveedor conoce a la persona); o *la encontramos, pero sin correo* (existe, pero nadie tiene su correo). En los dos últimos el botón ya no se vuelve a ofrecer, para no gastar créditos.',
      'Si el correo que aparece es de otra empresa, no se guarda: te avisa que parece que cambió de trabajo.',
    ].join('\n'),
    limites: 'El paso por Lusha depende de que un admin tenga encendido el correo en cascada Apollo → Lusha; si está apagado sólo busca en Apollo. Si el proveedor devuelve a alguien con otro nombre, no se guarda nada.',
    etiquetas: [
      { texto: 'Por revisar', archivo: CONTACTS_SIDEBAR },
      { texto: 'Revelar correo', archivo: IDENTITY_COMPLETION_CORE },
    ],
  },
  {
    key: 'traer-de-hubspot',
    titulo: 'El correo ya está en HubSpot: «Traer de HubSpot y revelar teléfono»',
    palabrasClave: ['traer de hubspot', 'ya existe en hubspot', 'ya esta en hubspot', 'contacto de hubspot', 'otro vendedor', 'revelar telefono hubspot'],
    roles: 'todos',
    ruta: '/contacts',
    requiere: ['CONTACT_ENRICHMENT_LINKEDIN_SEARCH_ENABLED'],
    contenido: [
      '*Cuándo sale:* buscas a una persona con «Un contacto por LinkedIn, correo o ID de HubSpot» y su correo ya existe en HubSpot. En vez de quedarte sin salida, el chat ofrece «Traer de HubSpot y revelar teléfono».',
      '*Qué hace:* la trae desde HubSpot por su ID (0 créditos), la deja en «Por revisar» y te muestra «Revisar ahora»; desde su ficha pides «Revelar teléfono» (Apollo → Lusha) si en HubSpot no tenía.',
      '*Sólo si puedes traerla:* el contacto no tiene dueño en HubSpot, o es tuyo, o alguna de sus empresas en HubSpot ya es una ficha de SellUp tuya o de tu equipo (por eso la responsable de la empresa puede traer sus contactos).',
      '*Si es de otro vendedor:* no aparece el botón y el chat lo dice. Puedes aprobarlo desde «Contactos en HubSpot» en la ficha de la empresa (si es tuya) o pedírselo a quien lo tiene.',
    ].join('\n'),
    limites: 'No cambia el dueño en HubSpot. El teléfono sí gasta créditos al revelarlo (Apollo y, si no lo tiene, Lusha).',
    etiquetas: [
      { texto: 'Un contacto por LinkedIn, correo o ID de HubSpot', archivo: SEARCH_MODES },
      { texto: 'Traer de HubSpot y revelar teléfono', archivo: LINKEDIN_SEARCH },
      { texto: 'Por revisar', archivo: CONTACTS_SIDEBAR },
      { texto: 'Revisar ahora', archivo: LINKEDIN_SEARCH },
      { texto: 'Revelar teléfono', archivo: CANDIDATES_TABLE },
      { texto: 'Contactos en HubSpot', archivo: 'src/components/hubspot/hubspot-contacts-section.tsx' },
    ],
  },
  {
    key: 'buscar-mas-numeros',
    titulo: 'Buscar más teléfonos de un contacto que ya tiene uno',
    palabrasClave: ['buscar mas numeros', 'mas telefonos', 'otro numero', 'numero adicional', 'otro telefono', 'telefono no sirve'],
    roles: 'todos',
    ruta: '/contacts?tab=candidates',
    requiere: ['ENABLE_SEARCH_MORE_PHONES'],
    contenido: [
      '*Dónde:* en la ficha de un candidato de Contactos › «Por revisar» que YA tiene un teléfono: «Buscar más números», debajo del teléfono.',
      '*Qué hace:* pide a Lusha (sólo Lusha) otros números de la persona. Un clic ejecuta, sin confirmación: el costo se lee debajo del botón antes de pulsar. El teléfono actual no se toca.',
      '*Para quién:* contactos que nacieron en Lusha y también los de Apollo o HubSpot; si Lusha no conoce a la persona, primero la identifica.',
      '*Costo:* 5 créditos de Lusha (6 si hay que identificarla antes). Respeta las reglas de presupuesto.',
    ].join('\n'),
    limites: 'Puede consumir créditos aunque Lusha no encuentre un número nuevo. Si no encuentra números adicionales no significa que la persona no tenga teléfono. No está en la ficha del contacto ya aprobado, sólo en la del candidato. Para un contacto SIN teléfono se usa «Revelar teléfono».',
    etiquetas: [
      { texto: 'Por revisar', archivo: CONTACTS_SIDEBAR },
      { texto: 'Buscar más números', archivo: 'src/components/contact-enrichment/search-more-phones-copy.ts' },
      { texto: 'Revelar teléfono', archivo: CANDIDATES_TABLE },
    ],
  },
  {
    key: 'verificar-contacto',
    titulo: '¿Sigue en la empresa? «Verificar con IA», «Verificar correo» y «Cambió de empresa»',
    palabrasClave: ['verificar con ia', 'verificar correo', 'cambio de empresa', 'sigue en la empresa', 'cargo actual', 'ya no trabaja', 'empleo actual'],
    roles: 'todos',
    ruta: '/contacts',
    contenido: [
      '*«Verificar con IA»* (bajo el cargo, en la ficha del candidato o del contacto en revisión): Claude busca a la persona en la web y confirma si sigue en la empresa y con qué cargo. Si cambió el cargo lo actualiza; si ya no está, te avisa. Muestra «Ver fuente» y luego «Verificar de nuevo». Cuesta ~US$0,02–0,05 por contacto (va a Uso de IA).',
      '*«Verificar correo»* (ficha del contacto aprobado con correo y LinkedIn): pregunta a Apollo por su LinkedIn dónde trabaja hoy y cuál es su correo (1 crédito) y, si Apollo no trae correo, a Lusha. No revela teléfonos.',
      '*«Cambió de empresa»:* el aviso que aparece cuando el correo o el empleo indican otra empresa. Opciones: enviarlo a revisión en la empresa nueva (con «Confirmar cambio»), «Sigue aquí» para descartar el aviso, o «Buscar su correo nuevo» si aún no lo tenemos.',
      '*Al confirmar el cambio:* se crea un candidato en «Por revisar» en la empresa nueva (para su responsable) con el correo nuevo, LinkedIn y todos sus teléfonos; en HubSpot recibe el correo nuevo como principal; y este contacto se archiva (se puede desarchivar).',
    ].join('\n'),
    limites: 'Si la web no aporta nada nuevo, se mantiene lo que dijo Apollo. Verificar con IA necesita el nombre y la empresa del contacto y presupuesto de Claude. Verificar correo y Buscar su correo nuevo gastan créditos de Apollo/Lusha.',
    etiquetas: [
      { texto: 'Verificar con IA', archivo: AI_VERIFY_BUTTON },
      { texto: 'Ver fuente', archivo: AI_VERIFY_BUTTON },
      { texto: 'Verificar de nuevo', archivo: AI_VERIFY_BUTTON },
      { texto: 'Verificar correo', archivo: EMAIL_CHECK_VIEW },
      { texto: 'Cambió de empresa', archivo: EMAIL_CHECK_PANEL },
      { texto: 'Confirmar cambio', archivo: EMAIL_CHECK_PANEL },
      { texto: 'Sigue aquí', archivo: EMAIL_CHECK_PANEL },
      { texto: 'Buscar su correo nuevo', archivo: EMAIL_CHECK_VIEW },
      { texto: 'Por revisar', archivo: CONTACTS_SIDEBAR },
    ],
  },
];
