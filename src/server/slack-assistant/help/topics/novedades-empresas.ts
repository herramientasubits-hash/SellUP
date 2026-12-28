// Guía de uso — Novedades de Empresas: ficha de la empresa (LinkedIn, otros dominios, HubSpot,
// contactos), buscador global, archivar/restaurar, «Enriquecer empresa de HubSpot», tablas y
// comentarios. Escrito desde el código (PRs #885–#962, investigación 03-12); cada «etiqueta» está
// vigilada por la prueba.
import type { HelpTopic } from '../types';

const SIDEBAR = 'src/components/layout/sidebar-nav.ts';
const RUMBO = 'src/components/ai/rumbo-labels.ts';
const KEY_FACTS = 'src/components/accounts/account-profile/account-key-facts.tsx';
const DETAIL_ACTIONS = 'src/components/accounts/account-detail-actions.tsx';
const EDIT_DRAWER = 'src/components/accounts/account-edit-drawer.tsx';
const VIEW_IN_HUBSPOT = 'src/components/hubspot/view-in-hubspot-button.tsx';
const ACCOUNT_PAGE = 'src/app/(sellup)/accounts/[accountId]/page.tsx';
const OTHER_SOURCES = 'src/components/accounts/account-other-sources-contacts-section.tsx';
const HUBSPOT_CONTACTS = 'src/components/hubspot/hubspot-contacts-section.tsx';
const HUBSPOT_REVIEW = 'src/components/accounts/account-hubspot-contacts-review.tsx';
const SEARCH_RUNS = 'src/modules/contact-enrichment/contact-search-runs-client.ts';
const HEADER = 'src/components/layout/app-header.tsx';
const SEARCH_ITEMS = 'src/components/search/sellup-search-items.ts';
const HUBSPOT_SEARCH_ITEMS = 'src/components/search/hubspot-search-items.ts';
const HUBSPOT_COMPANY_PREVIEW = 'src/components/hubspot/hubspot-company-preview-sheet.tsx';
const ARCHIVE_DIALOG = 'src/components/accounts/archive-account-dialog.tsx';
const RESTORE_DIALOG = 'src/components/accounts/restore-account-dialog.tsx';
const ACCOUNTS_TABLE = 'src/components/accounts/accounts-data-table-client.tsx';
const HUBSPOT_ENRICHMENT = 'src/components/prospect-batches/chat-wizard/wizard-hubspot-enrichment.tsx';
const TABLE_CONFIG = 'src/components/data-display/table-config-button.tsx';
const FILTER_HEADERS = 'src/components/data-table/data-table-filter-headers.tsx';
const NAVIGATION = 'src/config/navigation.ts';
const COMMENTS_PANEL = 'src/components/record-comments/record-comments-panel.tsx';
const COMMENT_ITEM = 'src/components/record-comments/record-comment-item.tsx';
const COMMENTS_INBOX = 'src/app/(sellup)/comments/comments-inbox-view.tsx';
const ACCOUNT_TABS = 'src/components/accounts/account-profile/account-page-tabs.tsx';

export const NOVEDADES_EMPRESAS_TOPICS: readonly HelpTopic[] = [
  {
    key: 'ficha-empresa',
    titulo: 'Ficha de la empresa: LinkedIn, otros dominios y HubSpot',
    palabrasClave: ['ficha de la empresa', 'editar empresa', 'linkedin', 'otros dominios', 'dominios secundarios', 'ver en hubspot', 'cambiar datos', 'pagina de la empresa'],
    roles: 'todos',
    ruta: '/accounts',
    contenido: [
      '*Dónde:* Empresas › «Lista de empresas» → abre una empresa (ficha lateral o su página).',
      '*A la vista:* «Sitio web», «Otros dominios» y «LinkedIn». Si falta uno, sale «Agregar» y abre el editor en ese campo.',
      '*Editar:* menú ⋯ → «Editar empresa» → completa «LinkedIn de la empresa» y «Otros dominios» (escribe el dominio y pulsa «Agregar») → «Guardar cambios».',
      '*Qué viaja a HubSpot al guardar:*',
      '• LinkedIn: se escribe siempre (si ya había otro, el formulario avisa antes).',
      '• Otros dominios: se suman a los de HubSpot, sin repetir; nunca se borran.',
      '• Tamaño, industria, país y sitio web: sólo si en HubSpot están vacíos; si no, el cambio queda sólo en SellUp y te lo avisa.',
      '*Para qué sirve:* la búsqueda de contactos usa todos los dominios y el LinkedIn; al terminar una búsqueda, si faltan, el aviso ofrece «Agregar».',
      '*«Ver en HubSpot»:* junto al nombre y el estado, abre la empresa en HubSpot (también en archivadas).',
    ].join('\n'),
    limites:
      'Sólo puede editar la empresa su responsable, su líder o un administrador. Un dominio que ya es de otra empresa en HubSpot no se acepta. Sin vínculo con HubSpot no hay botón de HubSpot y los cambios quedan sólo en SellUp.',
    etiquetas: [
      { texto: 'Lista de empresas', archivo: SIDEBAR },
      { texto: 'Sitio web', archivo: KEY_FACTS },
      { texto: 'Otros dominios', archivo: KEY_FACTS },
      { texto: 'LinkedIn', archivo: KEY_FACTS },
      { texto: 'Agregar', archivo: EDIT_DRAWER },
      { texto: 'Editar empresa', archivo: DETAIL_ACTIONS },
      { texto: 'LinkedIn de la empresa', archivo: EDIT_DRAWER },
      { texto: 'Guardar cambios', archivo: EDIT_DRAWER },
      { texto: 'Ver en HubSpot', archivo: VIEW_IN_HUBSPOT },
    ],
  },
  {
    key: 'ficha-empresa-contactos',
    titulo: 'Contactos en la ficha de la empresa (HubSpot, otras fuentes y Rumbo)',
    palabrasClave: ['contactos en hubspot', 'contactos de otras fuentes', 'aprobar contacto', 'rechazar contacto', 'fusionar', 'buscar contactos desde la empresa', 'revisar en empresa', 'pestaña contactos'],
    roles: 'todos',
    ruta: '/accounts',
    contenido: [
      '*Dónde:* abre la empresa → pestaña «Contactos». Hay tres bloques:',
      '• Los contactos ya aprobados.',
      '• «Contactos de otras fuentes»: lo que trajeron Apollo, Lusha y otras fuentes y espera decisión. En «Por revisar»: «Aprobar» o «Rechazar» (con motivo). En «Posibles duplicados»: «Fusionar» con el que ya existe o «Rechazar».',
      '• «Contactos en HubSpot»: los que están en HubSpot y todavía no en SellUp. El nombre abre su ficha (revelar, revisar); luego «Aprobar» o «Rechazar». Rechazar no toca HubSpot: queda en «Rechazados» del Agente 2A.',
      '*Rumbo desde la empresa:* «Buscar contactos con Rumbo IA» te pregunta en qué países buscar (hasta 3; viene marcado el de la empresa) y busca, sin confirmar la empresa; si ya hay una búsqueda de esa empresa en curso, te la muestra. La ficha sigue abierta al lado (en ventanas angostas, una a la vez).',
      '*Al terminar:* «Revisar en empresa» te lleva a esta pestaña; «Ver en Por revisar», a la cola general. La ficha se actualiza sola.',
    ].join('\n'),
    limites:
      'Sólo en empresas de tu alcance. Aprobar o rechazar no escribe en HubSpot. Buscar contactos usa créditos de los proveedores según las reglas de presupuesto.',
    etiquetas: [
      { texto: 'Contactos', archivo: ACCOUNT_PAGE },
      { texto: 'Contactos de otras fuentes', archivo: OTHER_SOURCES },
      { texto: 'Por revisar', archivo: OTHER_SOURCES },
      { texto: 'Aprobar', archivo: OTHER_SOURCES },
      { texto: 'Rechazar', archivo: OTHER_SOURCES },
      { texto: 'Posibles duplicados', archivo: OTHER_SOURCES },
      { texto: 'Fusionar', archivo: OTHER_SOURCES },
      { texto: 'Contactos en HubSpot', archivo: HUBSPOT_CONTACTS },
      { texto: 'Rechazados', archivo: HUBSPOT_REVIEW },
      { texto: 'Buscar contactos con Rumbo IA', archivo: RUMBO },
      { texto: 'Revisar en empresa', archivo: SEARCH_RUNS },
      { texto: 'Ver en Por revisar', archivo: SEARCH_RUNS },
    ],
  },
  {
    key: 'buscador-global',
    titulo: 'Buscador: todo SellUp y HubSpot, y «Traer a SellUp»',
    palabrasClave: ['buscador', 'buscar en todo', 'buscar por nit', 'buscar por correo', 'buscar por telefono', 'traer a sellup', 'traer de hubspot', 'ctrl k'],
    roles: 'todos',
    ruta: null,
    contenido: [
      '*Dónde:* arriba, «Buscar en todo…» (o ⌘K / Ctrl+K), desde cualquier pantalla.',
      '*Qué busca:* nombre, ID de SellUp o de HubSpot, NIT/RFC, dominio, correo o teléfono (da igual con o sin separadores), en todo SellUp —empresas, contactos, «Empresas por revisar», «Empresas descartadas», «Búsquedas», «Contactos por revisar»— y en HubSpot («En HubSpot»).',
      '*Abrir:* una empresa o un contacto de SellUp se abre en su ficha lateral. Lo que lleva alguien fuera de tu alcance dice «No puedes verla porque es de» y el nombre de quien la lleva.',
      '*De HubSpot:* «Consultar» abre la misma ficha con los datos de HubSpot. «Traer a SellUp» la crea en SellUp vinculada a HubSpot y a tu nombre (un contacto se trae con su empresa). Si ya estaba, abre la de siempre; si la lleva otra persona, te dice quién para que pidas que te la asignen.',
      '*Archivadas:* salen marcadas como archivadas, para restaurarlas.',
    ].join('\n'),
    limites:
      'Hacen falta al menos 2 letras (teléfono: 7 dígitos). Nunca duplica ni le quita una empresa a quien la lleva. Traer no escribe en HubSpot. Si HubSpot no responde, muestra sólo lo de SellUp.',
    etiquetas: [
      { texto: 'Buscar en todo…', archivo: HEADER },
      { texto: 'Empresas por revisar', archivo: SEARCH_ITEMS },
      { texto: 'Empresas descartadas', archivo: SEARCH_ITEMS },
      { texto: 'Búsquedas', archivo: SEARCH_ITEMS },
      { texto: 'Contactos por revisar', archivo: SEARCH_ITEMS },
      { texto: 'En HubSpot', archivo: HUBSPOT_SEARCH_ITEMS },
      { texto: 'No puedes verla porque es de', archivo: SEARCH_ITEMS },
      { texto: 'Consultar', archivo: HUBSPOT_SEARCH_ITEMS },
      { texto: 'Traer a SellUp', archivo: HUBSPOT_COMPANY_PREVIEW },
    ],
  },
  {
    key: 'archivar-restaurar-empresa',
    titulo: 'Archivar y restaurar una empresa',
    palabrasClave: ['archivar', 'restaurar', 'restaurar empresa', 'desarchivar', 'empresa archivada', 'sacar del pipeline'],
    roles: 'todos',
    ruta: '/accounts',
    contenido: [
      '*Archivar:* en la ficha, menú ⋯ → «Archivar empresa» y confirma. En «Lista de empresas» también por fila o en bloque (selecciona y «Archivar», hasta 200 a la vez).',
      '*Qué hace:* la saca del pipeline activo; no borra nada (contactos e historial quedan) y queda en auditoría.',
      '*Restaurar:* búscala en el buscador de arriba (sale marcada como archivada) → ábrela → menú ⋯ → «Restaurar empresa». Vuelve al estado que tenía, con su responsable, contactos e historial.',
    ].join('\n'),
    limites:
      'Cualquier persona, pero sólo sobre las empresas de su alcance. No se restaura si ya hay otra ficha activa de la misma empresa (te dice cuál usar).',
    etiquetas: [
      { texto: 'Archivar empresa', archivo: ARCHIVE_DIALOG },
      { texto: 'Lista de empresas', archivo: SIDEBAR },
      { texto: 'Archivar', archivo: ACCOUNTS_TABLE },
      { texto: 'Restaurar empresa', archivo: RESTORE_DIALOG },
    ],
  },
  {
    key: 'enriquecer-empresa-hubspot',
    titulo: 'Enriquecer una empresa de HubSpot (Agente 1)',
    palabrasClave: ['enriquecer empresa', 'enriquecer de hubspot', 'enrichment status', 'completar datos de empresa', 'nit razon social', 'enlace de hubspot'],
    roles: 'todos',
    ruta: '/accounts?tab=prospectos',
    requiere: ['ENABLE_PROSPECT_CHAT_WIZARD'],
    contenido: [
      '*Dónde:* el asistente de «Generar con Rumbo IA» → última opción «Enriquecer empresa de HubSpot». Reemplaza el «Enrichment status» que se pedía en HubSpot.',
      '*Pasos:* pega el enlace de la ficha de HubSpot o su ID → «Enriquecer».',
      '*Qué hace:* si la empresa no está en SellUp, la trae (con las reglas de «Traer a SellUp»); completa número fiscal, razón social, país, industria y tamaño en SellUp. Queda a tu nombre si no tenía responsable.',
      '*Al terminar:* «Ver la empresa» o «Enriquecer otra».',
    ].join('\n'),
    limites:
      'No escribe nada en HubSpot. Si la empresa la lleva otra persona, no te la asigna: te dice quién la tiene.',
    etiquetas: [
      { texto: 'Generar con Rumbo IA', archivo: RUMBO },
      { texto: 'Enriquecer empresa de HubSpot', archivo: HUBSPOT_ENRICHMENT },
      { texto: 'Enrichment status', archivo: HUBSPOT_ENRICHMENT },
      { texto: 'Enriquecer', archivo: HUBSPOT_ENRICHMENT },
      { texto: 'Traer a SellUp', archivo: HUBSPOT_COMPANY_PREVIEW },
      { texto: 'Ver la empresa', archivo: HUBSPOT_ENRICHMENT },
      { texto: 'Enriquecer otra', archivo: HUBSPOT_ENRICHMENT },
    ],
  },
  {
    key: 'configurar-tabla-y-filtros',
    titulo: 'Listas de empresas y contactos: «Configurar tabla» y filtros por columna',
    palabrasClave: ['configurar tabla', 'columnas', 'ordenar columnas', 'filtrar', 'filtro por columna', 'lista de empresas', 'lista de contactos', 'ocultar columnas'],
    roles: 'todos',
    ruta: '/accounts?tab=empresas',
    contenido: [
      '*Dónde:* Empresas › «Lista de empresas» y Contactos › «Lista de contactos» (y las demás tablas).',
      '*«Configurar tabla»* (ícono de ajustes sobre la tabla): elige qué columnas ves, arrástralas (desde toda la fila del panel o desde la cabecera) para cambiar el orden y fija las que no deben moverse. La columna «Objeto» dice de qué es cada dato (Empresa, Contacto, HubSpot…). «Restablecer» vuelve a como viene.',
      '*Filtros:* cada cabecera tiene su embudo: casillas (con «(Vacío)»), texto con «Contiene…», «Con dato» / «Sin dato», y fechas por rango o «Sin fecha».',
      '*Lista de empresas:* de entrada trae «Empresa en HubSpot», «Última actividad» (HubSpot o SellUp) y «Próxima actividad agendada»; en «Configurar tabla» hay más (estado y dueño en HubSpot, contactos, LinkedIn, identificación fiscal…).',
    ].join('\n'),
    limites:
      'La configuración se guarda en tu navegador (no se comparte ni viaja a otro equipo). Los datos de HubSpot son sólo lectura; si HubSpot no responde, la columna dice «Sin lectura de HubSpot».',
    etiquetas: [
      { texto: 'Lista de empresas', archivo: SIDEBAR },
      { texto: 'Lista de contactos', archivo: SIDEBAR },
      { texto: 'Configurar tabla', archivo: TABLE_CONFIG },
      { texto: 'Objeto', archivo: TABLE_CONFIG },
      { texto: 'Restablecer', archivo: TABLE_CONFIG },
      { texto: '(Vacío)', archivo: 'src/components/data-table/data-table-filters.ts' },
      { texto: 'Contiene…', archivo: FILTER_HEADERS },
      { texto: 'Con dato', archivo: FILTER_HEADERS },
      { texto: 'Sin dato', archivo: FILTER_HEADERS },
      { texto: 'Sin fecha', archivo: FILTER_HEADERS },
      { texto: 'Empresa en HubSpot', archivo: ACCOUNTS_TABLE },
      { texto: 'Última actividad', archivo: ACCOUNTS_TABLE },
      { texto: 'Próxima actividad agendada', archivo: ACCOUNTS_TABLE },
      { texto: 'Sin lectura de HubSpot', archivo: 'src/modules/accounts/list-signals.ts' },
    ],
  },
  {
    key: 'comentarios-y-alertas',
    titulo: 'Comentarios y alertas sobre datos',
    palabrasClave: ['comentario', 'comentarios', 'alerta', 'alertas', 'reportar dato', 'numero no existe', 'dato malo', 'marcar como resuelta'],
    roles: 'todos',
    ruta: '/comments',
    contenido: [
      '*En una ficha:* pestaña «Comentarios» de la empresa o del contacto (o el marcador junto a un dato, como el teléfono). Elige el dato, el tipo «Nota» o «Alerta», escribe y pulsa «Guardar nota» o «Registrar alerta».',
      '• Nota: queda como constancia en la ficha.',
      '• Alerta: queda abierta hasta que alguien la marque como resuelta (ej.: «llamé y el número no existe»).',
      '*Bandeja:* menú «Comentarios y alertas» (/comments). Filtra por estado («Alertas abiertas», «Resueltas», «Notas», «Todo»), de quién («Todo lo que puedo ver», «Empresas a mi cargo», «Escritos por mí») y por dato. En una alerta: «Marcar como resuelta», con una nota opcional de qué se hizo.',
    ].join('\n'),
    limites:
      'Cada quien ve y comenta sólo las fichas de su alcance. Sólo las alertas se resuelven (las notas no). No cambia el dato ni escribe en HubSpot: hay que corregirlo aparte.',
    etiquetas: [
      { texto: 'Comentarios', archivo: ACCOUNT_TABS },
      { texto: 'Nota', archivo: COMMENTS_PANEL },
      { texto: 'Alerta', archivo: COMMENTS_PANEL },
      { texto: 'Guardar nota', archivo: COMMENTS_PANEL },
      { texto: 'Registrar alerta', archivo: COMMENTS_PANEL },
      { texto: 'llamé y el número no existe', archivo: COMMENTS_PANEL },
      { texto: 'Comentarios y alertas', archivo: NAVIGATION },
      { texto: 'Alertas abiertas', archivo: COMMENTS_INBOX },
      { texto: 'Resueltas', archivo: COMMENTS_INBOX },
      { texto: 'Notas', archivo: COMMENTS_INBOX },
      { texto: 'Todo', archivo: COMMENTS_INBOX },
      { texto: 'Todo lo que puedo ver', archivo: COMMENTS_INBOX },
      { texto: 'Empresas a mi cargo', archivo: COMMENTS_INBOX },
      { texto: 'Escritos por mí', archivo: COMMENTS_INBOX },
      { texto: 'Marcar como resuelta', archivo: COMMENT_ITEM },
    ],
  },
];
