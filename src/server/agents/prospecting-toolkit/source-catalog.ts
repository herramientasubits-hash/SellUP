/**
 * Prospecting Toolkit — Catálogo estructurado de fuentes.
 *
 * Cubre las fuentes oficiales por país que SellUp conoce (Colombia, México,
 * Chile, Perú, Ecuador, Brasil, República Dominicana, Argentina, Guatemala,
 * Honduras, Costa Rica, Panamá, El Salvador, Paraguay, Uruguay, Estados Unidos
 * y España) más fuentes globales como fallback (OpenCorporates, Apollo).
 *
 * Las fuentes con aiFlowStatus `connected_identity_in_run` (número fiscal por
 * nombre en cada corrida) y `connected_free_discovery` (capa gratuita por
 * industria) describen cómo trabaja hoy el Agente 1, pero NO entran en
 * `getCatalogContext().recommendedSources` (ver isSourceEnabledForAutomatedFlow):
 * no cambian la puntuación de candidatos ni los planes de consulta.
 * Lusha: presente pero marcada como "no discovery" — filtrada en getCatalogContext.
 *
 * Principios:
 * - P0: fuente primaria oficial, alta confianza para el país
 * - P1: complementaria o de nicho, útil pero no suficiente sola
 * - P2: global o pagada, fallback de último recurso
 */

import type { CatalogSource } from './types';
import { PUBLIC_PROCUREMENT_CATALOG_SOURCES } from '@/server/prospect-batches/supplier-search/countries/catalog';

// ─── Identificadores fiscales por país ────────────────────────────────────────

export const FISCAL_IDENTIFIERS: Record<string, string> = {
  AR: 'CUIT',
  BO: 'NIT',
  BR: 'CNPJ',
  CL: 'RUT',
  CO: 'NIT',
  CR: 'Cédula Jurídica',
  DO: 'RNC',
  EC: 'RUC',
  GT: 'NIT',
  HN: 'RTN',
  MX: 'RFC',
  NI: 'RUC',
  PA: 'RUC',
  PE: 'RUC',
  PY: 'RUC',
  SV: 'NRC/NIT',
  UY: 'RUT',
  US: 'EIN',
  ES: 'NIF',
  VE: 'RIF',
};

// ─── Riesgos conocidos por país ───────────────────────────────────────────────

export const COUNTRY_RISKS: Record<string, string[]> = {
  CO: [
    'SIIS/Supersociedades cubre principalmente empresas medianas/grandes; microempresas pueden no aparecer.',
    'RUES puede tener datos desactualizados en sectores informales.',
    'SECOP II solo cubre proveedores del Estado; no representa todo el mercado.',
    'No asumir que toda empresa registrada en RUES está activa.',
    'Validar NIT antes de presentar la empresa — errores de transcripción son frecuentes.',
  ],
  MX: [
    'DENUE API tiene límite de registros por consulta; paginar correctamente.',
    'SIEM puede tener datos con 1-2 años de antigüedad para PYMES.',
    'DENUE nunca publica el RFC. El RFC por nombre sale de los contratos de CompraNet: sólo personas morales que le vendieron al Estado (2023-2025).',
    'Empresas del sector informal no aparecen en registros oficiales.',
    'CANAIVE/AMIA solo cubren sus sectores específicos.',
  ],
  CL: [
    'El RUT por nombre sale primero de la Nómina de personas jurídicas del SII (desde 1993, sin término de giro, con trabajadores informados) y, de respaldo, del Registro de Empresas y Sociedades (sólo constituidas desde 2013).',
    'ChileCompra (Mercado Público) solo cubre proveedores y compras del Estado chileno.',
    'Datos de contacto en fuentes públicas chilenas son escasos.',
    'No confundir RUT de persona natural con RUT de empresa.',
    'SII proporciona validación fiscal pero no perfil de empresa completo.',
  ],
  PE: [
    'SUNAT Padrón RUC es la fuente más confiable pero solo contiene datos tributarios.',
    'SEACE/OSCE solo cubre proveedores de contrataciones del Estado.',
    'PRODUCE Manufactura solo cubre sector manufacturero.',
    'Alta informalidad en algunos sectores — registros incompletos.',
    'Verificar estado activo en SUNAT antes de prospectar.',
  ],
  EC: [
    'SCVS/Supercias cubre principalmente grandes empresas obligadas a reportar.',
    'SERCOP cubre solo proveedores del Estado ecuatoriano.',
    'Datos de contacto en fuentes oficiales ecuatorianas son muy limitados.',
    'Distinguir RUC de persona natural vs empresa antes de prospectar.',
  ],
  BO: [
    'Bolivia no publica un padrón descargable: el NIT por nombre sale primero de la lista de grandes contribuyentes cargada (PRICO/GRACO de Impuestos y PRIO/OEA de la Aduana) y, si no está, del registro de comercio (SEPREC) en vivo, que puede tardar o fallar.',
    'El SEPREC en vivo va despacio (una petición cada 4 s, como mucho 45 segundos por corrida): las demás empresas quedan sin NIT.',
    'Las entidades públicas (alcaldías, gobernaciones, ministerios, cajas de salud) no tienen NIT publicado en ninguna fuente gratuita: llegan con su web de gob.bo cuando la hay.',
    'Las empresas unipersonales (personas) nunca se ofrecen; nombres repetidos o genéricos no dan un NIT seguro.',
  ],
  BR: [
    'CNPJ es la fuente más completa de LatAm pero puede incluir empresas inactivas.',
    'cnpj.ws es un tercero no oficial; validar disponibilidad y TOS antes de usar.',
    'Volumen masivo requiere filtrado cuidadoso por situação: Ativa.',
    'Datos de contacto en Receita Federal son mínimos.',
  ],
  AR: [
    'El número fiscal (CUIT) sale del Registro Nacional de Sociedades: sólo sociedades activas; no cubre personas humanas con actividad comercial.',
    'La capa gratuita por industria sólo propone sociedades que además son proveedoras del Estado (COMPR.AR): no representa todo el mercado.',
    'Un nombre repetido entre varias sociedades no da un CUIT seguro; queda como señal.',
  ],
  DO: [
    'El padrón de la DGII cubre RNC de empresas (9 dígitos); las personas físicas con cédula quedan fuera.',
    'La actividad económica de la DGII es texto libre: la capa gratuita sólo usa las actividades de la tabla aprobada por la dueña.',
    'La capa gratuita sólo propone empresas activas que además son proveedoras del Estado (DGCP).',
  ],
  GT: [
    'El NIT por nombre sólo cubre sociedades inscritas como proveedoras del Estado en el RGAE (snapshot 2025).',
    'El snapshot es de un solo año: altas y bajas posteriores no se reflejan.',
    'Nombres repetidos o genéricos no dan un NIT seguro.',
  ],
  HN: [
    'El RTN por nombre sólo cubre personas jurídicas que participaron en compras públicas (ONCAE y SEFIN, 2018-2026).',
    'Las personas naturales nunca se guardan: su RTN lleva el año de nacimiento.',
    'Nombres repetidos o genéricos no dan un RTN seguro.',
  ],
  PA: [
    'Panamá no publica un padrón de RUC abierto: el RUC por nombre cubre a quien vende o compra al Estado (PanamaCompraEnCifras) y a los Grandes Contribuyentes de la DGI.',
    'Las cédulas de personas naturales nunca se guardan.',
    'Nombres repetidos o genéricos no dan un RUC seguro.',
  ],
  SV: [
    'El Salvador no publica un padrón con NIT (Hacienda lo considera confidencial): el NIT por nombre sale de los listados de Hacienda que sí lo traían (Grandes Contribuyentes 2019, Grandes y Medianos 2012, Zonas Francas, entidades públicas y alcaldías 2014). Empresas nuevas o pequeñas no están.',
    'El tramo «gran / mediano contribuyente» es de 2019 o 2012 y se decide por impuestos y ventas, no por trabajadores: queda en la ficha y no decide el tamaño.',
    'Las personas naturales de esos listados nunca se guardan; nombres repetidos o genéricos no dan un NIT seguro.',
  ],
  NI: [
    'Las fuentes oficiales de Nicaragua (DGI, SISCAE, Registro Público, CETREX) no responden desde fuera del país: el RUC por nombre sale de la lista de Grandes Contribuyentes de la DGI (copias 2019-2020 del Internet Archive) y de las licencias sanitarias del MINSA (salud, farmacéuticas, dispositivos médicos y alimentos).',
    'Una empresa mediana que no es Gran Contribuyente ni tiene licencia sanitaria no aparece: queda sin RUC.',
    'El RUC de persona jurídica es «J» + 13 dígitos; las cédulas de personas naturales nunca se guardan.',
    'Nombres repetidos o genéricos no dan un RUC seguro.',
  ],
  VE: [
    'Venezuela no publica un padrón de empresas con RIF alcanzable: el RNC prohíbe el rastreo (robots.txt), el SENIAT bloquea las consultas desde fuera del país y no publica la lista de contribuyentes especiales. El RIF por nombre sale de la Bolsa de Caracas, la SUDEASEG, la SUNAVAL (copia de 2022), GLEIF y las webs oficiales que lo muestran: cubre sobre todo finanzas, seguros, empresas que cotizan y entes públicos.',
    'Una empresa privada que no cotiza ni está regulada (Polar, Farmatodo, las petroleras mixtas) no aparece: queda sin RIF.',
    'Tamaño parcial: el SENIAT no publica la condición de contribuyente especial. Traen tamaño los 13 bancos (trabajadores de SUDEBAN, junio de 2022), las 15 aseguradoras con más primas (tramo «grande» de la SUDEASEG 2024, no decide solo), 78 entes públicos (cargos de la Ley de Presupuesto 2016 de la ONAPRE, presupuestados) y 4 empresas de Great Place to Work. Corredoras, ajustadoras, alcaldías, gobernaciones y el resto: lo pone el proveedor en la corrida.',
    'Nombres repetidos o genéricos no dan un RIF seguro.',
  ],
  PY: [
    'El padrón público de RUC (SET/DNIT) sólo trae sociedades activas con RUC 80…; no indica sector ni tamaño.',
    'El RUC se guarda con dígito verificador (por ejemplo 80002201-7).',
    'Un nombre repetido no da un RUC seguro; queda como señal.',
  ],
  CR: [
    'Costa Rica no publica un padrón completo de sociedades: la cédula por nombre cubre PYMES activas del MEIC (enero de 2025) y proveedores del Estado de SICOP con nombre.',
    'Las empresas grandes casi no aparecen (la lista del MEIC es de micro, pequeñas y medianas).',
    'Nombres repetidos o genéricos no dan una cédula segura.',
  ],
  UY: [
    'El RUT por nombre sólo cubre organizaciones que alguna vez se inscribieron como proveedoras del Estado (RUPE).',
    'Las marcas que no son la razón social no dan RUT; nombres repetidos o genéricos tampoco.',
    'La capa gratuita sólo ofrece a quien le vende al Estado; ARCE no publica webs y Uruguay no publica tamaño por empresa (sólo Gobierno lleva funcionarios de la ONSC).',
  ],
  US: [
    'No existe un registro público de EIN para todas las empresas: sólo cubre empresas que presentan ante la SEC y organizaciones sin ánimo de lucro grandes del IRS.',
    'Empresas privadas que no cotizan ni presentan ante la SEC no tienen EIN público.',
    'El EIN no tiene dígito verificador: un error de transcripción no se detecta.',
  ],
  ES: [
    'España no publica el NIF de las empresas en ningún registro abierto.',
    'El NIF por nombre sólo cubre sociedades que ganaron contratos públicos (Plataforma de Contratación del Sector Público).',
    'Empresas que nunca contrataron con el sector público no aparecen.',
  ],
};

// ─── Reglas globales del agente ───────────────────────────────────────────────

export const GLOBAL_RULES: string[] = [
  'No usar Lusha para discovery; solo para enriquecimiento de contactos bajo demanda.',
  'Apollo solo como fallback explícito cuando fuentes públicas no alcanzan el objetivo.',
  'HubSpot duplicate check obligatorio antes de presentar empresa como nueva.',
  'No inventar website, LinkedIn, ni datos de contacto.',
  'Máximo 25 empresas candidatas por ejecución.',
  'Usar identificador fiscal del país como ancla de deduplicación cuando esté disponible.',
];

// ─── Catálogo de fuentes ──────────────────────────────────────────────────────

export const CATALOG_SOURCES: CatalogSource[] = [

  // ── Colombia ────────────────────────────────────────────────────────────────
  {
    key: 'co_siis',
    name: 'Supersociedades SIIS',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected',
    connectionMode: 'automatic_enrichment',
    nextAction:
      'Snapshot SIIS 2024 cargado con 10.000 empresas. Es la primera fuente de NIT por nombre en cada corrida del Agente 1 (Apollo, Lusha, Tavily, Claude, banco, rescate e importación) y alimenta la capa gratuita colombiana por industria (tabla de actividades CIIU aprobada por la dueña el 06-10-2026) antes de pagar a proveedores. Su web (SECOP II y correo de Supersociedades, sólo si el dominio lleva el nombre) está cargada desde el 06-10-2026 (≈4.900 de 10.000). Recargar cuando SIIS publique un nuevo año (ya existe el corte 2025 en datos.gov.co).',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://siis.ia.supersociedades.gov.co/',
    automationLevel: 'high',
    recommendedUse:
      'Snapshot de Supersociedades (SIIS 2024, 10.000 empresas) cargado en SellUp. En cada corrida del Agente 1 (Apollo, Lusha e importación) es la primera fuente para completar el NIT por nombre de empresa; si no da un NIT seguro, el Agente 1 consulta en vivo el registro de las Cámaras de Comercio (Personas Jurídicas Cámaras de Comercio). También alimenta la capa gratuita colombiana por industria (co_siis_discovery): la industria sale del código CIIU con la tabla aprobada por la dueña (06-10-2026: la misma por división que Argentina, Chile y Ecuador, más mayoristas de medicamentos y cosméticos y farmacias en Salud, y mayoristas y tiendas de informática y telecomunicaciones en Tecnología), propone primero las que más facturan y nunca repite lo que SellUp ya tiene. Con la web cargada, también da el NIT por la web de la candidata. Aporta además señales financieras (ingresos, utilidades, activos, patrimonio) para priorizar empresas medianas y grandes.',
    limitations: [
      'Cobertura limitada a empresas reportadas o supervisadas por Supersociedades — no representa todo el universo empresarial colombiano',
      'No cubre microempresas ni empresas no vigiladas',
      'Datos con rezago de 1-2 años respecto al ejercicio fiscal',
      'No incluye datos de contacto (emails, teléfonos)',
      'La capa gratuita por CIIU sólo propone empresas que están en SIIS: no reemplaza la búsqueda con proveedores',
      'Se lee de la carga controlada en SellUp, nunca del Excel de SIIS en cada búsqueda',
      'Requiere recarga anual o manual cuando SIIS publique nuevo Excel',
    ],
    riskNotes: [
      'Que una empresa no esté en SIIS no significa que no exista — por eso, sin NIT seguro, el Agente 1 recurre a las Cámaras de Comercio',
      'Un nombre repetido o genérico no da un NIT seguro',
      'Snapshot 2024 cargado exitosamente (10.000 registros) — monitorear actualización anual',
    ],
  },
  {
    key: 'co_public_entities',
    name: 'Entidades públicas (CHIP + SIGEP II) — NIT por web y tamaño',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Conectada en el código: en cada corrida del Agente 1 da el NIT de alcaldías, gobernaciones, ministerios, E.S.E. y demás entidades públicas por la WEB de la candidata, con sus servidores públicos como tamaño oficial. Cargada y verificada en Prod el 06-10-2026 (autorizada): 4.929 entidades, ≈3.550 con web (descargas públicas de datos.gov.co).',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.datos.gov.co/Hacienda-y-Cr-dito-P-blico/ENTIDADES-P-BLICAS-REGISTRADAS-EN-EL-SISTEMA-CHIP/5c7g-ptic',
    automationLevel: 'high',
    recommendedUse:
      'Directorio de entidades públicas de Colombia armado con dos fuentes gratuitas de datos.gov.co: el CHIP de la Contaduría General (NIT, nombre, municipio y página web publicada por la propia entidad) y la Caracterización del Empleo Público del SIGEP II (servidores públicos por entidad, junio 2026). Medido el 06-10-2026: 89 de 275 empresas colombianas sin NIT eran entidades públicas, que no están en las cámaras de comercio y cuya razón social no se parece a su nombre de uso («Alcaldía de Ipiales» es «Ipiales»). En cada corrida (Apollo, Lusha, Tavily, Claude, banco, rescate, capa gratuita e importación), si el SIIS no dio un NIT seguro, el Agente 1 busca la web de la candidata en este directorio: host exacto primero, luego el dominio registrable; si varias entidades comparten la web, gana la que lleva el mismo nombre o la cabeza de la entidad (alcaldía, gobernación, ministerio). Los servidores públicos llegan al filtro ICP de tamaño por el mismo camino que el SII de Chile.',
    limitations: [
      'Sólo entidades que reportan al CHIP o al SIGEP II; las que no publican web sólo se encuentran por nombre.',
      'El SIGEP cuenta servidores de planta, no contratistas: el tamaño real puede ser mayor.',
      'Personería y concejo comparten el NIT del municipio: sus servidores se suman al municipio.',
      'Snapshot estático — se rearma desde las descargas públicas cuando se recargue.',
    ],
    riskNotes: [
      'Un dominio del Estado (.gov.co, .mil.co) nunca identifica a una empresa privada.',
      'Si varias entidades comparten la web y ninguna coincide por nombre ni es la cabeza, queda sólo como pista.',
      'No se guardan correos ni personas: sólo el dominio y el número de servidores.',
    ],
  },
  {
    key: 'co_public_entities_discovery',
    name: 'Entidades públicas — capa gratuita de Gobierno (200+ servidores)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Conectada en el código como capa gratuita de Gobierno para Colombia. Se alimenta de la carga de co_public_entities (4.929 entidades, verificada en Prod el 06-10-2026; ≈150 de Gobierno con 200 o más servidores y con web).',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.datos.gov.co/Funci-n-p-blica/Caracterizaci-n-del-Empleo-P-blico/h8rs-jxum',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita colombiana para la industria Gobierno (decisión de la dueña, 06-10-2026): antes de pagar a Apollo o Lusha, el Agente 1 propone entidades públicas de administración (alcaldías, gobernaciones, ministerios, departamentos administrativos, superintendencias, agencias, institutos y órganos autónomos) con 200 o más servidores públicos según el SIGEP II, de mayor a menor, con su NIT, su web y, desde el 07-10, sus servidores en la ficha del candidato («SIGEP», servidores de planta). Las E.S.E. (hospitales públicos) y las empresas de servicios públicos quedan clasificadas en Salud y Energía pero no se ofrecen. El SIIS no sirve para Gobierno: sólo tiene 5 filas de administración pública, todas empresas privadas mal clasificadas.',
    limitations: [
      'Sólo entidades con 200 o más servidores de planta en el SIGEP II: los municipios pequeños no se ofrecen.',
      'Universidades públicas, empresas industriales y comerciales del Estado y sociedades de economía mixta no tienen industria y no se ofrecen.',
      'Nunca repite lo que SellUp ya tiene (candidatas o descartes por NIT).',
    ],
    riskNotes: [
      'Las entidades que propone pasan a revisión humana; no se crean cuentas automáticamente.',
    ],
  },
  {
    key: 'co_datos_gov',
    name: 'datos.gov.co',
    sellupUse: 'technical_container',
    aiFlowStatus: 'not_applicable',
    connectionMode: 'not_applicable',
    nextAction: 'No mostrar como fuente directa del wizard',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'public_dataset',
    url: 'https://www.datos.gov.co/',
    automationLevel: 'low',
    recommendedUse:
      'Proveedor técnico de datasets públicos de Colombia sobre Socrata/SODA. No debe usarse como fuente monolítica de discovery; las capacidades operativas deben implementarse mediante datasets específicos validados.',
    limitations: [
      'Portal heterogéneo con miles de datasets; la calidad depende de cada dataset.',
      'No usar como fuente genérica de prospectos.',
      'Cada dataset requiere validación individual de cobertura, columnas, actualización y filtros.',
      'Algunos datasets son regionales, desactualizados o no empresariales.',
      'Usar subfuentes específicas para discovery, enriquecimiento, validación o señales.',
    ],
    riskNotes: [
      'Riesgo crítico: tratar datos.gov.co como fuente única puede producir resultados caóticos.',
      'Se deben separar datasets operativos con source_key propio.',
      'Validar estado, cobertura y fecha de actualización por dataset.',
      'En datasets de empresas, filtrar registros activos cuando aplique.',
    ],
  },
  {
    key: 'co_personas_juridicas_cc',
    name: 'Personas Jurídicas Cámaras de Comercio',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected',
    connectionMode: 'automatic_enrichment',
    nextAction:
      'Conectada a enrichment por NIT y a la búsqueda en vivo del NIT por nombre dentro de cada corrida, cuando Supersociedades (SIIS) no da un NIT seguro.',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.datos.gov.co/resource/c82u-588k.json',
    automationLevel: 'high',
    recommendedUse:
      'Registro de personas jurídicas de las Cámaras de Comercio (datos del RUES) publicado en datos.gov.co (dataset c82u-588k). Dos usos en el Agente 1: (1) validación y enriquecimiento por NIT — razón social, estado de matrícula, CIIU y renovación; (2) búsqueda en vivo del NIT por nombre dentro de cada corrida cuando Supersociedades (SIIS) no da un NIT seguro: busca por el comienzo del nombre, sólo empresas con NIT y matrícula no cancelada, y exige que el núcleo del nombre coincida exactamente. Medido sobre 206 empresas colombianas reales sin NIT: 14 NIT seguros y 7 señales.',
    limitations: [
      'Cobertura parcial: solo cámaras que publican en datos.gov.co.',
      'No reemplaza RUES como fuente principal nacional.',
      'Mezcla registros activos y cancelados; la búsqueda por nombre descarta las matrículas canceladas.',
      'No debe usarse como discovery universal de Colombia.',
      'Búsqueda por nombre con límites: 4 segundos por consulta y máximo 60 consultas por corrida.',
      'Un nombre de una sola palabra sin forma societaria (por ejemplo, sólo la marca) cuenta solo como señal, nunca como NIT seguro.',
    ],
    riskNotes: [
      'Si datos.gov.co falla 3 veces seguidas, la búsqueda por nombre se apaga para el resto de la corrida; la corrida sigue sin ese NIT.',
      'Varias empresas con el mismo núcleo de nombre dan solo una señal, no un NIT seguro.',
      'Requiere normalización de NIT, razón social y estado de matrícula.',
      'Endpoint Socrata validado: https://www.datos.gov.co/resource/c82u-588k.json',
    ],
  },
  {
    key: 'co_secop2_proveedores',
    name: 'SECOP II Proveedores Registrados',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'connected',
    connectionMode: 'automatic_enrichment',
    nextAction: 'Conectada a enrichment B2G por NIT',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.datos.gov.co/resource/qmzu-gj57.json',
    automationLevel: 'high',
    recommendedUse:
      'Señal comercial B2G y enriquecimiento de empresas registradas como proveedoras del Estado. Útil para identificar empresas activas en contratación pública, datos de contacto, categoría principal, tipo de empresa y representante legal.',
    limitations: [
      'No es fuente de discovery universal.',
      'Solo cubre empresas registradas como proveedoras del Estado.',
      'Debe filtrarse esta_activa cuando aplique.',
      'Puede solaparse con co_secop2, que representa compras públicas/contratos.',
    ],
    riskNotes: [
      'Usar como señal comercial post-discovery, no como única fuente de prospección.',
      'Complementa co_secop2: proveedores registrados vs procesos/contratos.',
      'Endpoint Socrata validado: https://www.datos.gov.co/resource/qmzu-gj57.json',
    ],
  },
  {
    key: 'co_rues',
    name: 'RUES (Registro Único Empresarial)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected',
    connectionMode: 'wizard_discovery',
    nextAction:
      'Son los mismos datos de las Cámaras de Comercio: la conexión técnica es la fuente «Personas Jurídicas Cámaras de Comercio» (co_personas_juridicas_cc).',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.rues.org.co/',
    automationLevel: 'high',
    recommendedUse:
      'Fuente oficial de referencia para validación legal en Colombia. En SellUp los datos del RUES llegan por el dataset c82u-588k de las Cámaras de Comercio en datos.gov.co, que es la fuente técnica conectada «Personas Jurídicas Cámaras de Comercio»: el Agente 1 la usa para validar por NIT (matrícula, estado, cámara, CIIU, renovación) y para buscar el NIT por nombre en cada corrida cuando Supersociedades no lo da.',
    limitations: [
      'El canal automático actual no representa el RUES nacional completo.',
      'El dataset Socrata c82u-588k tiene cobertura parcial según las cámaras que publican datos.',
      'No reemplaza una consulta nacional completa o convenio oficial con RUES/Confecámaras.',
      'No incluye datos comerciales completos como teléfono, email, sitio web o decisores.',
      'La consulta directa a rues.org.co puede requerir interacción de navegador/captcha y no debe automatizarse mediante scraping.',
    ],
    riskNotes: [
      'Riesgo principal: asumir cobertura nacional completa cuando el canal automático actual es parcial.',
      'Usar como validación parcial, no como única prueba legal definitiva.',
      'Mantener rues.org.co como referencia manual/oficial, no como canal de scraping.',
      'Endpoint automático actual: https://www.datos.gov.co/resource/c82u-588k.json (el mismo de co_personas_juridicas_cc).',
    ],
  },
  {
    key: 'co_secop2',
    name: 'SECOP II (Compras Públicas)',
    sellupUse: 'not_for_ai_flow',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Usar solo como referencia contextual. Para enrichment automático usar co_secop2_proveedores.',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'procurement',
    url: 'https://www.secop.gov.co/',
    automationLevel: 'low',
    recommendedUse: 'Señal contextual de contratación pública / mercado B2G. No usar como adapter automático. Para proveedor registrado usar co_secop2_proveedores. No duplicar lógica.',
    limitations: [
      'No tiene adapter propio.',
      'Puede confundirse con co_secop2_proveedores.',
      'No debe entrar al flujo automático del Agente 1.',
      'Solo empresas que venden al Estado colombiano.',
    ],
    riskNotes: [
      'No usar como fuente automática de discovery ni enrichment.',
      'Para proveedor registrado y datos estructurados de contratación, usar co_secop2_proveedores.',
      'Mantener co_secop2 como señal contextual, no como adapter operativo.',
    ],
  },
  {
    key: 'cl_chilecompra_orders',
    name: 'ChileCompra — órdenes de compra mensuales («Proveedores de una empresa»)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Conectada en el código (AGENT1-SUPPLIER-SEARCH-CL-1) sólo para «Proveedores de una empresa» en Chile. Necesita la migración 150 aplicada y la carga del resumen (scripts/source-catalog/run-cl-chilecompra-orders-load.ts, 12 meses). Sin carga, el paso no reconoce ninguna entidad y sigue sólo Claude.',
    countryCodes: ['CL'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'pending_validation',
    type: 'procurement',
    url: 'https://datos-abiertos.chilecompra.cl/descargas',
    automationLevel: 'medium',
    recommendedUse:
      'Sólo para «Proveedores de una empresa»: con la referencia reconocida entre las entidades compradoras cargadas (nombre normalizado, sin «I»/«Ilustre» de las municipalidades), se leen sus proveedores empresa con al menos CLP 10 millones comprados en la ventana, filtrados por la industria pedida según el UNSPSC de lo que más le venden a ESA entidad (tabla aprobada, regla del 50 %). Tamaño oficial con los trabajadores del SII. Casi ningún proveedor chileno trae web en nuestras fuentes: van a Descartadas para que el rescate de Claude busque el sitio. Cada candidato lleva «Proveedor de X» con la orden de compra en Mercado Público como prueba.',
    limitations: [
      'Sin consulta en vivo: la API de Mercado Público pide un ticket que no se pudo obtener; se cargan los archivos mensuales abiertos.',
      'Hay que recargar cada mes para no quedar atrás.',
      'Sólo proveedores con RUT de empresa (≥ 76.000.000) y pares con al menos CLP 10 millones en la ventana.',
      'Casi sin web: el rendimiento depende del rescate de Claude (cuesta).',
    ],
    riskNotes: [
      'Nunca se guardan personas, contactos, cuentas ni el texto de las órdenes: sólo el resumen comprador × proveedor.',
      'Tabla public_procurement_supplier_links sólo para service_role (RLS sin políticas).',
    ],
  },
  {
    key: 'co_secop2_buyer_suppliers',
    name: 'SECOP II — proveedores de una entidad pública («Proveedores de una empresa»)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_signal',
    nextAction:
      'Conectada (AGENT1-SUPPLIER-SEARCH-PUBLIC-1/2) sólo para «Proveedores de una empresa» en Colombia: cuando la referencia es una entidad pública, consulta en vivo los contratos firmados de SECOP II (datos.gov.co, dataset jbjy-vk9h) antes de pagar a Claude. Verificada en Producción el 15-10-2026 (Alcaldía de Medellín × Tecnología: 59 proveedores leídos, 12 ofrecidos, 7 nuevos para revisar y no estaban en HubSpot, US$0 en SECOP). Sus filas cuentan para la meta como la capa gratuita y, si SECOP trae proveedores de la entidad, Claude no corre (decisión de la dueña 15-10: Claude no halló nada útil para entidades públicas).',
    countryCodes: ['CO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.datos.gov.co/Gastos-Gubernamentales/SECOP-II-Contratos-Electr-nicos/jbjy-vk9h',
    automationLevel: 'high',
    recommendedUse:
      'Sólo para «Proveedores de una empresa»: si la referencia coincide de forma única con una entidad pública cargada (co_public_entities), se leen sus proveedores con NIT de los últimos dos años y del año en curso, filtrados por la industria pedida según el código UNSPSC de lo que más le venden a ESA entidad (tabla UNSPSC → macro aprobada por la dueña para Paraguay, regla del 50 %). Fuera las otras entidades públicas (salvo las mixtas que también están en el SIIS). Con web (SIIS o entidades) van al lote; sin web, a Descartadas para que el rescate de Claude busque su sitio. Cada candidato lleva «Proveedor de X» con la página del proceso en SECOP como prueba.',
    limitations: [
      'Sólo entidades públicas colombianas: una empresa privada de referencia sigue sólo con Claude.',
      'La referencia tiene que coincidir con un único nombre del registro de entidades (exacto o por el comienzo, prefiriendo la cabeza de la entidad).',
      'Industrias sin códigos UNSPSC en la tabla (Gobierno, Educación) no consultan SECOP.',
      'La industria del proveedor es la de lo que le vende a esa entidad, no la de toda su actividad.',
      'Chile (ChileCompra) queda para cuando haya ticket de la API de Mercado Público.',
      'AUDIT-HARDENING-1: fuera consorcios y uniones temporales (no son una empresa a la que venderle) y contratos con estado «Cancelado»; el NIT se agrupa sin dígito de verificación pero se consulta con las formas crudas que guarda SECOP.',
      'AUDIT-HARDENING-1: si el nombre de la referencia casa con demasiadas entidades se responde «entidad ambigua» en vez de elegir una de una lista cortada. Las siglas de las entidades nacionales más nombradas (ICBF, SENA, DIAN, ministerios, superintendencias, universidades públicas…) se traducen a su nombre oficial con una tabla curada de 86 (co-entity-aliases.ts, nombres y NIT del SIGEP II); una sigla fuera de la tabla, o de una entidad regional o local, sigue sin casar: hay que escribir el nombre de la entidad.',
    ],
    riskNotes: [
      'Nunca se piden ni se guardan cuentas bancarias, banco ni representante legal de SECOP: la consulta nombra sólo NIT, nombre, monto, fecha, código UNSPSC y página del proceso.',
      'Sin llave: usa el cupo anónimo de datos.gov.co (SOCRATA_APP_TOKEN opcional).',
    ],
  },
  {
    key: 'co_minsalud_reps',
    name: 'MinSalud REPS',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected',
    connectionMode: 'automatic_enrichment',
    nextAction: 'Conectada a enrichment salud por NIT',
    countryCodes: ['CO'],
    sectors: ['salud', 'health', 'farmaceutico', 'pharmaceutical', 'clinica', 'hospital', 'ips', 'eps', 'laboratorio'],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.reps.gov.co/',
    automationLevel: 'high',
    recommendedUse:
      'Fuente P0 para sector salud: discovery sectorial y validación/enriquecimiento de prestadores habilitados. Dataset Socrata REPS validado (c36g-9fc2) con NIT, razón social, naturaleza jurídica, clase prestador, departamento, municipio, dirección, teléfono, email, sede, código habilitación.',
    limitations: ['Solo sector salud — no multisectorial.'],
    riskNotes: [
      'Endpoint Socrata validado: https://www.datos.gov.co/resource/c36g-9fc2.json',
      'Validar cobertura y actualización antes de uso en producción.',
    ],
  },
  {
    key: 'co_superfinanciera',
    name: 'Superfinanciera Colombia',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected',
    connectionMode: 'automatic_enrichment',
    nextAction: 'Conectada a enrichment financiero por NIT',
    countryCodes: ['CO'],
    sectors: ['financiero', 'fintech', 'banca', 'banco', 'seguros', 'financial', 'banking', 'insurance', 'aseguradora'],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.superfinanciera.gov.co/',
    automationLevel: 'high',
    recommendedUse:
      'Fuente P0 para sector financiero supervisado: bancos, aseguradoras, fiduciarias, fondos. Dataset Socrata validado (sr9n-792w) para entidades vigiladas con NIT, razón social, tipo entidad, ciudad, dirección, email, web, representante legal.',
    limitations: ['Solo sector financiero regulado — no multisectorial.'],
    riskNotes: [
      'Endpoint Socrata validado: https://www.datos.gov.co/resource/sr9n-792w.json',
      'Validar cobertura y actualización antes de uso en producción.',
    ],
  },

  // ── Colombia — Innovación / Emprendimiento ──────────────────────────────────
  {
    key: 'co_innpulsa',
    name: 'iNNpulsa Colombia (MinComercio)',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: señal manual innovación',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'innovacion', 'startups', 'emprendimiento', 'technology', 'innovation', 'startup_ecosystem'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'other',
    url: 'https://www.innpulsacolombia.com/',
    automationLevel: 'manual',
    recommendedUse:
      'Señal comercial cualitativa para identificar empresas innovadoras, startups, emprendimientos o beneficiarias de programas públicos de innovación/emprendimiento. Útil como contexto comercial y priorización manual, no como fuente automática de discovery o validación legal.',
    limitations: [
      'No tiene API pública de empresas.',
      'No existe dataset público estructurado en datos.gov.co validado para beneficiarios iNNpulsa.',
      'No tiene directorio público estable de empresas beneficiarias.',
      'No sirve para discovery principal ni validación legal/NIT.',
      'La información pública está dispersa en convocatorias, PDFs, noticias o páginas institucionales.',
      'La cobertura es acotada a programas específicos y puede estar desactualizada.',
    ],
    riskNotes: [
      'No automatizar extracción desde el sitio institucional ni paneles internos.',
      'Mantener como señal manual hasta contar con API, dataset público o acceso formal autorizado.',
      'Los datos de beneficiarios pueden estar incompletos, no estandarizados o sin clasificación sectorial.',
      'No usar como fuente de creación masiva de prospectos.',
      'Reevaluar si iNNpulsa publica datasets estructurados o acceso oficial.',
    ],
  },

  // ── Colombia — Tecnología (Hito 16Y.1) ─────────────────────────────────────
  {
    key: 'co_fedesoft',
    name: 'Fedesoft (Federación Colombiana de Software y TI)',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'paused',
    connectionMode: 'not_connected',
    nextAction: 'Pausada por bloqueo upstream (captcha/protección SiteGround). No debe correr automáticamente hasta tener snapshot cargado o ruta estable.',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'software', 'tic', 'servicios_ti', 'technology', 'software_development', 'it_services'],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.fedesoft.org/',
    automationLevel: 'low',
    recommendedUse: 'Señal sectorial tech / software Colombia. Útil como fuente futura o contextual. No usar automáticamente en wizard mientras upstream esté bloqueado. Requiere snapshot controlado o archivo manual verificable antes de reactivar.',
    limitations: [
      'Upstream bloquea carga automática desde Node por captcha/protección SiteGround.',
      'No depender de consulta live.',
      'No marcar como connected hasta tener snapshot cargado o alternativa estable.',
      'Cobertura acotada a empresas afiliadas a Fedesoft; no representa todo el universo de empresas TI en Colombia.',
      'No reemplaza RUES ni co_personas_juridicas_cc para validación legal/NIT.',
    ],
    riskNotes: [
      'No usar como live dependency del wizard — la carga se pausa si Fedesoft responde con captcha/protección SiteGround.',
      'Usar exclusivamente snapshot controlado si se reactiva; no consultar en vivo contra el upstream.',
      'Conector REST y ETL snapshot existen, pero el bloqueo actual es upstream (captcha), no falta de desarrollo.',
      'Puede usarse como señal contextual si se obtiene data manualmente.',
      'Reevaluar cuando SiteGround deje de bloquear o se tenga acceso alternativo autorizado.',
    ],
  },
  {
    key: 'co_colombia_fintech',
    name: 'Colombia Fintech (Asociación Fintech de Colombia)',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: señal manual fintech',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'fintech', 'financiero', 'pagos', 'technology', 'payments', 'financial_technology'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.colombiafintech.co/',
    automationLevel: 'low',
    recommendedUse:
      'Señal sectorial manual para identificar empresas vinculadas al ecosistema fintech colombiano. Útil como contexto comercial y priorización cualitativa cuando una empresa ya fue identificada por fuentes con NIT, como RUES, cámaras o Superfinanciera. No debe usarse como fuente automática de discovery ni como validación legal.',
    limitations: [
      'No expone NIT en el directorio público ni en la API REST disponible.',
      'No permite validación legal ni deduplicación fiscal confiable.',
      'La API REST WordPress es parcial y no expone todos los campos útiles como ciudad, website, vertical o contacto.',
      'Parte del contenido de perfiles puede estar protegido por login.',
      'No representa todo el universo fintech colombiano; cubre principalmente miembros afiliados.',
      'No debe usarse como fuente automática de creación masiva de prospectos.',
    ],
    riskNotes: [
      'Riesgo principal: sin NIT no hay anclaje confiable contra RUES, cámaras o Superfinanciera.',
      'No automatizar extracción por HTML mientras no exista dataset estructurado o API completa.',
      'Mantener como señal manual/gremial hasta contar con una fuente pública con NIT.',
      'Evitar tratar todos los miembros como fintechs puras; algunos pueden ser consultoras, aliados, universidades u otros actores de cadena de valor.',
      'Reevaluar si Colombia Fintech publica dataset abierto, descarga estructurada o API con NIT y verticales.',
      'Preservar gating fintech actual en query-builder si existe, pero no ampliar automatización.',
    ],
  },
  {
    key: 'co_colombia_digital',
    name: 'Colombia Digital',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: referencia editorial TIC',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'transformacion_digital', 'tic', 'technology', 'digital_transformation', 'ict'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.colombiadigital.net/',
    automationLevel: 'manual',
    recommendedUse: 'Referencia editorial/manual sobre transformación digital y ecosistema TIC colombiano. Puede servir como contexto sectorial cualitativo, pero no como fuente de discovery, validación legal, enriquecimiento automático o creación de prospectos.',
    limitations: [
      'No es un directorio de empresas.',
      'No expone NIT ni identificadores legales de terceros.',
      'No tiene API pública ni descarga estructurada para empresas.',
      'No sirve para discovery ni validación legal.',
      'Los casos públicos disponibles son pocos y principalmente de entidades públicas.',
      'El contenido es principalmente editorial, institucional o de casos de éxito.',
    ],
    riskNotes: [
      'Riesgo principal: confundir Colombia Digital con un directorio del ecosistema digital cuando en realidad no publica una base empresarial estructurada.',
      'No automatizar extracción desde contenido editorial.',
      'No usar como fuente de creación masiva de prospectos.',
      'Mantener solo como referencia manual de contexto TIC.',
      'El dominio colombiadigital.net debe seguir bloqueado como candidato empresarial en filtros pre-LLM.',
      'Reevaluar únicamente si se publica un dataset estructurado, API oficial o directorio con NIT.',
    ],
  },
  {
    key: 'co_andicom',
    name: 'ANDICOM (Congreso TIC Colombia / CINTEL)',
    sellupUse: 'contextual_signal',
    aiFlowStatus: 'source_guided',
    connectionMode: 'source_guided_query',
    nextAction: 'Mantener solo como señal contextual Tavily',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'telecomunicaciones', 'software', 'servicios_ti', 'technology', 'telecommunications', 'ict'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.andicom.co/',
    automationLevel: 'low',
    recommendedUse: 'Señal contextual de búsqueda para identificar empresas visibles en el ecosistema TIC colombiano a través de sponsors, expositores o participación en ANDICOM/CINTEL. Útil para source-guided queries de tecnología en Colombia, pero no como fuente estructurada de discovery, validación legal, enrichment automático o creación de prospectos.',
    limitations: [
      'No expone NIT ni identificadores legales de empresas.',
      'No tiene API pública ni descarga estructurada de sponsors/expositores.',
      'La información disponible depende de la edición anual del evento y puede cambiar.',
      'Los listados públicos son principalmente logos, nombres comerciales y enlaces web.',
      'Puede incluir multinacionales, entidades públicas, gremios, speakers o aliados que no son prospectos colombianos directos.',
      'No debe usarse como fuente única de discovery ni como validación legal.',
    ],
    riskNotes: [
      'Riesgo principal: sin NIT no hay anclaje fiscal ni deduplicación confiable contra RUES, cámaras o SIIS.',
      'Mantener únicamente como señal contextual para búsquedas web guiadas.',
      'No desarrollar pipeline estructurado mientras no exista API, dataset o listado con NIT.',
      'Evitar scraping agresivo de HTML, imágenes o logos del evento.',
      'Preservar filtros para que andicom.co y CINTEL no aparezcan como empresas candidatas.',
      'Reevaluar solo si ANDICOM/CINTEL publica un listado estructurado con NIT, razón social y año de participación.',
    ],
  },
  {
    key: 'co_ruta_n',
    name: 'Ruta N (Ecosistema Innovación Medellín)',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: señal manual Medellín/startups',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'innovacion', 'startups', 'software', 'technology', 'innovation', 'startup_ecosystem'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'other',
    url: 'https://www.rutanmedellin.org/',
    automationLevel: 'manual',
    recommendedUse: 'Señal manual cualitativa para identificar startups, empresas innovadoras o actores relacionados con el ecosistema Ruta N en Medellín/Antioquia. Puede servir como contexto comercial local, pero no como fuente automática de discovery, validación legal, enrichment o creación de prospectos.',
    limitations: [
      'No tiene API pública ni dataset estructurado de empresas.',
      'No expone NIT ni identificadores legales.',
      'No existe directorio público empresarial consumible automáticamente.',
      'La información útil suele estar en noticias, convocatorias, logos o contenido editorial no estructurado.',
      'StartIA requiere login y no ofrece API pública validada.',
      'Cobertura limitada a Medellín/Antioquia y a programas puntuales.',
    ],
    riskNotes: [
      'Riesgo principal: sin NIT no hay anclaje fiscal ni deduplicación confiable contra RUES, cámaras o SIIS.',
      'No automatizar scraping de noticias, logos o contenido editorial.',
      'No usar como fuente de creación masiva de prospectos.',
      'Mantener solo como señal manual/local de innovación.',
      'Preservar el bloqueo de rutanmedellin.org como candidato empresarial.',
      'Reevaluar únicamente si Ruta N, StartIA o Alcaldía de Medellín publican API pública, dataset estructurado o directorio con NIT.',
    ],
  },
  {
    key: 'co_microsoft_partners',
    name: 'Microsoft Partner Directory Colombia',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Post-MVP: posible enrichment manual cloud',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'cloud', 'software', 'integradores', 'technology', 'cloud_computing', 'it_services', 'enterprise_software'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'commercial_provider',
    url: 'https://www.microsoft.com/en-us/solution-providers/home',
    automationLevel: 'low',
    recommendedUse:
      'Señal sectorial/manual para identificar empresas tecnológicas o integradores relacionados con el ecosistema Microsoft en Colombia. Puede servir como enriquecimiento futuro post-discovery para candidatos ya identificados por fuentes con NIT, agregando contexto de partner Microsoft, soluciones cloud, designaciones o especializaciones. No debe usarse como fuente automática de discovery, validación legal ni creación de prospectos.',
    limitations: [
      'No expone NIT/RUT ni identificadores legales.',
      'No expone razón social legal.',
      'No tiene API pública estable ni descarga estructurada del directorio.',
      'La fuente pública funciona como React SPA y no debe consumirse mediante scraping frágil.',
      'Puede incluir partners multinacionales o empresas que atienden Colombia sin ser empresas colombianas.',
      'No permite deduplicación fiscal confiable contra RUES, cámaras, SIIS o SECOP.',
    ],
    riskNotes: [
      'Riesgo principal: sin NIT no hay anclaje fiscal ni deduplicación confiable.',
      'No usar como fuente de discovery automático ni como source-guided query independiente.',
      'No desarrollar conector mientras no exista API pública, dataset estructurado o acceso formal autorizado.',
      'Evitar scraping de la React SPA o endpoints internos no documentados.',
      'Usar solo como señal/enrichment futuro post-discovery por matching conservador nombre+ciudad.',
      'Patrón similar a AWS Partners: útil como señal cloud, débil como fuente de datos.',
    ],
  },
  {
    key: 'co_aws_partners',
    name: 'AWS Partner Network Colombia',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Post-MVP: posible enrichment manual cloud',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'cloud', 'infraestructura_ti', 'technology', 'cloud_computing', 'infrastructure', 'devops'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'commercial_provider',
    url: 'https://partners.amazonaws.com/',
    automationLevel: 'low',
    recommendedUse: 'Señal sectorial/manual para identificar empresas tecnológicas o integradores relacionados con el ecosistema AWS en Colombia. Puede servir como enriquecimiento futuro post-discovery para candidatos ya identificados por fuentes con NIT, agregando contexto de partner AWS, competencias, tier, certificaciones o especializaciones cloud. No debe usarse como fuente automática de discovery, validación legal ni creación de prospectos.',
    limitations: [
      'No expone NIT/RUT ni identificadores legales.',
      'No expone razón social legal.',
      'No tiene API pública oficial/documentada ni descarga estructurada para uso productivo.',
      'La fuente pública depende de una SPA y endpoints internos no garantizados.',
      'Puede incluir multinacionales o partners que atienden Colombia sin ser empresas colombianas.',
      'No permite deduplicación fiscal confiable contra RUES, cámaras, SIIS o SECOP.',
    ],
    riskNotes: [
      'Riesgo principal: sin NIT no hay anclaje fiscal ni deduplicación confiable.',
      'No usar como fuente de discovery automático ni como source-guided query independiente.',
      'No desarrollar conector mientras no exista API pública, dataset estructurado o acceso formal autorizado.',
      'Evitar scraping o dependencia productiva de endpoints internos no documentados de AWS.',
      'Usar solo como señal/enrichment futuro post-discovery mediante matching conservador por nombre, website o ciudad.',
      'Patrón similar a Microsoft Partners: útil como señal cloud, débil como fuente de datos.',
    ],
  },
  {
    key: 'co_getonboard',
    name: 'GetOnBoard Colombia',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: señal manual hiring tech',
    countryCodes: ['CO'],
    sectors: ['tecnologia', 'software', 'startups', 'talento_tech', 'technology', 'software_development', 'tech_talent'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'other',
    url: 'https://www.getonbrd.com/',
    automationLevel: 'low',
    recommendedUse: 'Identificar empleadores tech activos en Colombia a través de vacantes publicadas. Señal indirecta de empresa tech con capacidad de contratación.',
    limitations: ['Señal de actividad laboral, no directorio formal de empresas', 'Cobertura limitada a empresas que publican en la plataforma'],
  },

  // ── México ─────────────────────────────────────────────────────────────────
  {
    key: 'mx_denue',
    name: 'DENUE / INEGI API',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected',
    connectionMode: 'wizard_discovery',
    nextAction:
      'Conectada como capa gratuita mexicana por industria antes de pagar a proveedores: consulta en vivo la API de DENUE (gratuita, con el token de INEGI guardado en la bóveda) usando la tabla SCIAN v2 aprobada por la dueña. DENUE nunca publica RFC: desde el 05-10 cada empresa que esta capa propone busca su RFC por nombre en «CompraNet — RFC por nombre» (mx_compranet_rfc_registry) y, si no, en las listas del SAT y Nuevo León (mx_rfc_public_lists_registry), antes de revisar duplicados, y lo trae sólo con coincidencia segura (como el nombre de DENUE es oficial, un nombre de una sola palabra como «AXTEL» vale si hay UN solo RFC con ese nombre; decisión de la dueña 06-10). Los organismos públicos genéricos se completan con su estado o municipio («GOBIERNO DEL ESTADO», «SECRETARIA DE SALUD», «H. AYUNTAMIENTO»…) y las sucursales del IMSS y del ISSSTE cuentan como la institución. Desde el 06-10 no vuelve a proponer lo que SellUp ya tiene en revisión o en Descartadas (igual en todos los países con buscador gratuito).',
    countryCodes: ['MX'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.inegi.org.mx/servicios/api_denue.html',
    automationLevel: 'high',
    recommendedUse:
      'Directorio oficial de INEGI con más de 5 millones de establecimientos. En el Agente 1 es la capa gratuita mexicana por industria: antes de pagar a Apollo o Lusha consulta en vivo la API de DENUE con la tabla SCIAN v2 aprobada por la dueña (por ejemplo, bibliotecas públicas → Gobierno), sólo establecimientos de 51 o más personas, alternando actividades, y deja una fila por empresa (razón social y nombre comercial). Guarda el sitio web o dominio cuando DENUE lo publica. DENUE nunca publica RFC: el RFC lo pone CompraNet por nombre cuando la empresa le vendió al Estado.',
    limitations: [
      'DENUE nunca publica RFC: sólo lo tienen las empresas que también aparecen en CompraNet o en las listas del SAT y Nuevo León con el mismo nombre.',
      'Es registro de establecimiento físico, no necesariamente la razón social fiscal.',
      'Puede devolver múltiples establecimientos para una misma marca o grupo empresarial; SellUp deja una fila por empresa.',
      'Sólo propone establecimientos de 51 o más personas: empresas más pequeñas no entran por esta vía.',
      'El sitio web sólo aparece cuando DENUE lo publica.',
      'Datos con actualización cada 1-2 años — puede incluir establecimientos ya cerrados.',
      'Requiere token de acceso INEGI con rate limit por consulta.',
    ],
    riskNotes: [
      'No usar como fuente fiscal — no escribe tax_identifier.',
      'No enviar a HubSpot como RFC validado bajo ninguna circunstancia.',
      'Las empresas que propone pasan a revisión humana.',
      'Mantener tax_identifier_resolution.status = not_resolvable_automatically para México.',
    ],
  },
  {
    key: 'mx_datos_gob',
    name: 'datos.gob.mx (Portal Datos Abiertos México)',
    sellupUse: 'technical_container',
    aiFlowStatus: 'not_applicable',
    connectionMode: 'not_applicable',
    nextAction: 'No mostrar como fuente directa del wizard. Si aparece un dataset útil, crear subfuente específica con su propia key.',
    countryCodes: ['MX'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'public_dataset',
    url: 'https://datos.gob.mx/',
    automationLevel: 'low',
    recommendedUse:
      'Portal agregador de datasets públicos mexicanos. No usar como fuente directa del wizard — es un contenedor técnico. Si se identifica un dataset útil (DENUE histórico, SIEM, sectorial), crear una subfuente específica con su propia key y validación individual.',
    limitations: [
      'No es un dataset único — agrega miles de datasets con calidad variable.',
      'No hay dataset RFC empresarial útil para MVP.',
      'Cada dataset requiere validación individual de cobertura, columnas, fecha de actualización y filtros.',
      'Algunos datasets son regionales, desactualizados o no empresariales.',
    ],
    riskNotes: [
      'No tratar como fuente directa de discovery — puede producir resultados caóticos si se usa sin validación.',
      'Validar estado, cobertura y fecha de actualización por dataset antes de crear subfuente.',
    ],
  },
  {
    key: 'mx_siem',
    name: 'SIEM (Sistema de Información Empresarial Mexicano)',
    sellupUse: 'not_for_ai_flow',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Solo referencia manual. No automatizar en MVP. Sin API pública usable.',
    countryCodes: ['MX'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'official_registry',
    url: 'http://www.siem.gob.mx/',
    automationLevel: 'manual',
    recommendedUse:
      'Solo referencia manual si el equipo comercial necesita consultarlo. No automatizar en MVP. Registro con Cámara de Comercio para PYMES.',
    limitations: [
      'Sin API pública usable para automatización.',
      'Registro pagado o vía cámaras — no acceso libre masivo.',
      'Puede tener datos con 1-2 años de antigüedad para PYMES.',
      'No apto para resolución automática de RFC.',
      'Cobertura menor que DENUE.',
    ],
    riskNotes: [
      'No conectar al flujo automático del Agente 1 en MVP.',
      'No usar para resolución de RFC.',
    ],
  },
  {
    key: 'mx_canaive',
    name: 'CANAIVE (Cámara Nacional de la Industria del Vestido)',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: señal manual sector textil/moda.',
    countryCodes: ['MX'],
    sectors: ['textil', 'manufactura textil', 'moda', 'clothing', 'garment', 'apparel', 'textile', 'vestido', 'confeccion'],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.canaive.org.mx/',
    automationLevel: 'manual',
    recommendedUse:
      'Señal manual sector textil/moda mexicano. Directorio de empresas afiliadas. No usar para discovery automático ni para resolución de RFC.',
    limitations: [
      'Solo afiliados a la cámara — no representa todo el sector.',
      'Sin API — consulta manual.',
      'No entrega RFC.',
    ],
    riskNotes: [
      'No automatizar discovery desde esta fuente.',
      'No usar para resolución de RFC.',
    ],
  },
  {
    key: 'mx_amia',
    name: 'AMIA (Asociación Mexicana de la Industria Automotriz)',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: señal manual sector automotriz.',
    countryCodes: ['MX'],
    sectors: ['automotriz', 'automotive', 'autopartes', 'auto parts', 'vehiculo', 'vehicle', 'manufactura automotriz'],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.amia.com.mx/',
    automationLevel: 'manual',
    recommendedUse:
      'Señal manual sector automotriz mexicano. OEMs y Tier-1. No usar para discovery automático ni para resolución de RFC.',
    limitations: [
      'Solo miembros asociados.',
      'Sin API — consulta directa.',
      'No entrega RFC.',
    ],
    riskNotes: [
      'No automatizar discovery desde esta fuente.',
      'No usar para resolución de RFC.',
    ],
  },

  // ── México — Compras Públicas y Asociaciones Sectoriales ───────────────────
  {
    key: 'mx_compranet_rfc_registry',
    name: 'CompraNet — RFC por nombre (personas morales con contratos del Estado)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '26.393 personas morales cargadas (contratos CompraNet 2023-2025, carga autorizada el 05-10). El Agente 1 completa el RFC por nombre en cada corrida de México: Apollo, Tavily, Claude y, desde el 05-10, también la capa gratuita de DENUE. Si aquí no hay RFC seguro, se intenta «SAT y Nuevo León — RFC por nombre» (mx_rfc_public_lists_registry).',
    countryCodes: ['MX'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://upcp-compranet.buengobierno.gob.mx/cnetassets/datos_abiertos_contratos_expedientes/',
    automationLevel: 'high',
    recommendedUse:
      'México no publica un padrón de RFC y DENUE no lo trae. Los contratos anuales de CompraNet (datos abiertos, CSV) sí traen el RFC y la razón social de cada proveedor. Se carga una fila por RFC de PERSONA MORAL (12 caracteres) de los contratos 2023-2025: 26.393 empresas, el 100 % con nombre único, 1.873 con estratificación GRANDE o NO MIPYME. RFC seguro sólo cuando exactamente un RFC tiene ese mismo núcleo de nombre; un nombre de una sola palabra sin forma societaria queda como pista.',
    limitations: [
      'Sólo empresas que le vendieron al Gobierno federal entre 2023 y 2025: una empresa que no aparece no significa que no exista.',
      'Nunca personas físicas (RFC de 13 caracteres) ni extranjeros (EXT…).',
      'La forma societaria se quita también escrita sin puntos («SA DE CV», «SAB DE CV», «S DE RL DE CV»…); «A.C.» con puntos cuenta igual que «AC» desde el 05-10; desde el 06-10 también se quitan IAP / IBP / ABP (asistencia y beneficencia privada), SPR (producción rural) y la forma escrita de cualquier manera («SA CV», «S A P I DE CV», «S DE P.R. DE R.L.», «SAPI DE CV SOFOM ENR»…).',
      'La estratificación es la que declaró el proveedor en su contrato más reciente (MICRO, PEQUEÑA, MEDIANA, GRANDE, NO MIPYME…): sirve de pista de tamaño, no es un dato confirmado. Desde el 06-10 llega al gate ICP de tamaño junto con el RFC: MICRO (0–10) y PEQUEÑA (11–50) descartan por pequeña; MEDIANA y GRANDE no deciden solas.',
    ],
    riskNotes: [
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
    ],
  },
  {
    key: 'mx_rfc_public_lists_registry',
    name: 'SAT, Nuevo León y CDMX — RFC por nombre (importadores, donatarias, proveedores)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Respaldo de CompraNet en el RFC por nombre de cada corrida de México (Apollo, Tavily, Claude y la capa gratuita de DENUE). 82.504 personas morales cargadas el 06-10 (autorizada); con los padrones de proveedores de la Ciudad de México (SAF 2021–2026 y datos abiertos) pasan a 90.954, 8.203 con estratificación (Nuevo León y CDMX). La estratificación llega al gate ICP de tamaño.',
    countryCodes: ['MX'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.sat.gob.mx/minisitio/PadronImportadoresExportadores/',
    automationLevel: 'medium',
    recommendedUse:
      'Listas oficiales públicas con RFC y razón social: SAT Padrón de Importadores y sus sectoriales (~70.000 empresas privadas medianas y grandes), SAT Directorio de Donatarias Autorizadas sólo activas (~9.900: universidades privadas, colegios, ONG) padrón de proveedores de Nuevo León (~2.900) y padrones de proveedores de la Ciudad de México (SAF art. 121 fr. XXXIV 2021–2026 y datos abiertos, ~8.400 RFC más), los dos con estratificación MICRO/PEQUEÑA/MEDIANA/GRANDE. Jalisco y Estado de México no se pudieron descargar (captcha / sin respuesta); Veracruz 2019 y Chihuahua 2017 descartados por viejos. Se usa sólo cuando CompraNet no da un RFC seguro, con la misma regla: RFC seguro sólo si exactamente un RFC tiene ese núcleo de nombre. Medido con 177 nombres reales de México: CompraNet sola 11 RFC seguros, con estas listas 26.',
    limitations: [
      'Sólo empresas que importan/exportan, donatarias autorizadas o proveedoras de Nuevo León: una empresa que no aparece no significa que no exista.',
      'El padrón de importadores se publica en PDF (2.130 páginas): la carga lo extrae con scripts/source-catalog/extract-mx-rfc-public-lists.py.',
      'Nunca personas físicas (RFC de 13 caracteres). No se guardan teléfonos, correos, domicilios ni representantes.',
      'La estratificación sólo existe para proveedores de Nuevo León y de la Ciudad de México y es la que declaró la empresa: pista de tamaño, no dato confirmado. Desde el 06-10 llega al gate ICP de tamaño junto con el RFC (MICRO y PEQUEÑA descartan por pequeña).',
    ],
    riskNotes: [
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
      'CompraNet manda: si CompraNet ya da un RFC seguro, esta lista no se consulta.',
    ],
  },
  {
    key: 'mx_compranet',
    name: 'CompraNet (Compras Gubernamentales México)',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Señal manual. Los contratos de CompraNet SÍ se usan para el RFC por nombre: ver «CompraNet — RFC por nombre» (mx_compranet_rfc_registry), carga de los CSV anuales de datos abiertos.',
    countryCodes: ['MX'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'procurement',
    url: 'https://compranet.hacienda.gob.mx/',
    automationLevel: 'low',
    recommendedUse:
      'Señal B2G potencial de proveedores del Estado mexicano. No activar automáticamente hasta reconfirmar endpoint nuevo de Compras MX / CompraNet 5.0.',
    limitations: [
      'Endpoint anterior caído o migrado — sin confirmación de acceso a datos estructurados.',
      'Cobertura limitada a proveedores con contratos con el gobierno federal mexicano.',
      'Requiere validación de datos abiertos post-migración a CompraNet 5.0.',
      'No entrega RFC de forma confiable.',
    ],
    riskNotes: [
      'No conectar al flujo automático hasta confirmar endpoint operativo.',
      'No usar para resolución de RFC.',
      'Fuente pública — sin costo ni ToS restrictivo conocido una vez validado el endpoint.',
    ],
  },
  {
    key: 'mx_amiti',
    name: 'AMITI (Asociación Mexicana de la Industria de Tecnologías de la Información)',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: señal manual sector tecnología. Directorio pequeño.',
    countryCodes: ['MX'],
    sectors: ['tecnologia', 'software', 'tic', 'servicios_ti', 'technology', 'it_services', 'software_development'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.amiti.org.mx/',
    automationLevel: 'manual',
    recommendedUse:
      'Señal manual sector tecnología mexicano. ~200 empresas afiliadas. No usar para discovery masivo ni para resolución de RFC.',
    limitations: [
      'Solo ~200 afiliados — directorio pequeño, no fuente masiva.',
      'Sin API — consulta manual del directorio web.',
      'RFC no disponible en directorio público.',
    ],
    riskNotes: [
      'No automatizar discovery desde esta fuente.',
      'No usar para resolución de RFC.',
    ],
  },
  {
    key: 'mx_fintech_mx',
    name: 'Fintech México (Asociación FinTech de México)',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Sin acción: señal manual sector fintech. Validar URL activa antes de reactivar.',
    countryCodes: ['MX'],
    sectors: ['tecnologia', 'fintech', 'financiero', 'pagos', 'technology', 'payments', 'financial_technology'],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.fintechmx.com/',
    automationLevel: 'manual',
    recommendedUse:
      'Señal manual sector fintech mexicano. Directorio de empresas miembro. No usar para discovery masivo ni para resolución de RFC.',
    limitations: [
      'Volumen reducido — directorio de miembros, no fuente masiva.',
      'Sin API pública — consulta manual del directorio.',
      'Pendiente validación de URL activa y cobertura del directorio.',
      'No entrega RFC.',
    ],
    riskNotes: [
      'Verificar URL y disponibilidad del directorio antes de cualquier uso.',
      'No automatizar discovery desde esta fuente.',
      'No usar para resolución de RFC.',
    ],
  },

  // ── Chile ───────────────────────────────────────────────────────────────────
  {
    key: 'cl_res',
    name: 'RES / datos.gob.cl',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected',
    connectionMode: 'wizard_discovery',
    nextAction:
      'Chile NO tiene capa gratuita por industria activa: el camino antiguo que leía esta fuente está apagado (0 empresas en Prod). El RUT por nombre en cada corrida usa otra carga del mismo registro: «Registro de Empresas y Sociedades — RUT por nombre» (cl_res_registry, 1.265.085 sociedades).',
    countryCodes: ['CL'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://datos.gob.cl/',
    automationLevel: 'high',
    recommendedUse: 'Discovery principal en Chile. Portal de datos abiertos con datasets de empresas activas por sector.',
    limitations: [
      'No incluye sector, giro, CIIU ni actividad económica; requiere validación posterior de industria/fit.',
      'No incluye contactos comerciales, correos, teléfonos ni decisores.',
      'Puede incluir empresas recién constituidas, microempresas o sociedades con capital muy bajo.',
      'Puede incluir EIRL u otros tipos donde el RUT asociado requiera revisión para no confundir persona natural con empresa.',
      'No debe usarse como fuente única para priorización comercial sin señales adicionales.',
      'El RUT por nombre no sale de esta entrada: lo completa cl_res_registry, una carga aparte del Registro de Empresas y Sociedades.',
    ],
    riskNotes: [
      'Usar como discovery estructurado inicial de empresas chilenas, no como validación completa de ICP.',
      'No inferir sector ni tamaño comercial únicamente desde RES.',
      'Requiere revisión humana o señales complementarias para industria, fit y prioridad comercial.',
      'No usar como sustituto del SII para validación tributaria.',
      'El RUT sólo se escribe por la búsqueda por nombre de cl_res_registry, con reglas conservadoras (los homónimos quedan como señal).',
    ],
  },
  {
    key: 'cl_sii_registry',
    name: 'SII — Nómina de personas jurídicas (RUT por nombre + trabajadores)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '1.699.728 personas jurídicas activas del SII cargadas (02-10-2026). Primera fuente de RUT de Chile en cada corrida del Agente 1; si no da RUT seguro, sigue cl_res_registry.',
    countryCodes: ['CL'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.sii.cl/sobre_el_sii/nominapersonasjuridicas.html',
    automationLevel: 'high',
    recommendedUse:
      'Nómina pública y gratuita del Servicio de Impuestos Internos: todas las personas jurídicas desde 1993 (RUT, razón social, subtipo, término de giro) y, por año comercial, tramo según ventas, trabajadores dependientes informados y actividad económica. Se cargan las 1.699.728 SIN término de giro (sin EIRL, sociedades de hecho, comunidades, sucesiones, juntas de vecinos, clubes ni sindicatos); 809.116 con trabajadores informados en 2024 y 5.695 con 200 o más. El 82,1 % de los nombres es único. Cubre las empresas anteriores a 2013 que el Registro de Empresas y Sociedades no tiene (149 de 150 RUT de una muestra de cl_res_registry están aquí).',
    limitations: [
      '«Trabajadores dependientes informados» no es el tamaño total de la empresa: es un estimado oficial con su año (2024), nunca un dato confirmado.',
      'El número de trabajadores sólo viaja con un RUT seguro (mismo RUT), nunca con homónimos.',
      'Organismos públicos con la forma común: «I/Ilustre Municipalidad de X» = «Municipalidad de X» y «Servicio … Salud … Hospital X» = «Hospital X» (corrida de Chile del 05-10).',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
      'Actividad: texto del SII y código de 6 dígitos (el que coincide con la actividad del año; si no, el primero publicado).',
    ],
    riskNotes: [
      'Cerca de 1 de cada 5 nombres se repite: esos casos quedan como señal, no como RUT seguro.',
      'Universidades, organismos públicos, municipalidades y fundaciones SÍ se cargan: también son clientes de UBITS.',
    ],
  },
  {
    key: 'cl_sii_name_alias',
    name: 'SII — nombre comercial dentro de la razón social, para el RUT (Chile)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Cargada el 07-10-2026 (autorizado): 4.111 claves (palabra final de la razón social, única en todo cl_sii_registry, de sociedades con 10+ trabajadores; sin las razones sociales cortadas a 40 caracteres). Recarga después de cada recarga de cl_sii_registry: scripts/source-catalog/run-cl-sii-name-alias-etl.ts --apply (con SELLUP_ALLOW_LARGE_SOURCE_IMPORT=true y SELLUP_CONFIRMED_SOURCE_KEY=cl_sii_name_alias).',
    countryCodes: ['CL'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.sii.cl/sobre_el_sii/nominapersonasjuridicas.html',
    automationLevel: 'high',
    recommendedUse:
      'Clave de nombre extra para encontrar el RUT de la MISMA sociedad del SII cuando se la conoce por la palabra que cierra su razón social: «Transemel» es «EMPRESA DE TRANSMISION ELECTRICA TRANSEMEL S A» (corrida Chile × Energía del 07-10-2026). Junto con esta fuente, el RUT por nombre de Chile prueba variantes del nombre (sin restos de la web, cada parte de un nombre doble, sin «Chile» al final) y reconoce las siglas de 55 organismos públicos y empresas del Estado (INJUV, Junaeb, SENDA, PDI con su web, CORFO…), con el RUT leído del SII, y las marcas de los grupos grandes del comercio (Paris, Jumbo, Santa Isabel, Easy, Líder, Unimarc, Tottus, Ripley, Cruz Verde, Ahumada) siempre con su web oficial. Entre homónimos exactos gana la única sociedad con 50+ trabajadores si las demás informan 0 (Tricot).',
    limitations: [
      'Sólo la palabra final, de 5 o más letras, que no sea genérica y que salga en UNA sola sociedad de todo el registro.',
      'Un alias sólo da RUT seguro si la web del candidato lleva esa palabra; si no, queda como señal.',
      'Sólo sociedades con 10 o más trabajadores informados al SII.',
      'Snapshot estático — se recarga junto con cl_sii_registry.',
    ],
    riskNotes: [
      'Una palabra que comparten varias sociedades (p. ej. «BANMEDICA», que está en el centro de servicios compartidos y en Banmédica Internacional) no se guarda.',
      'El alias apunta siempre a la misma sociedad del registro: no es otra fuente de identidad.',
    ],
  },
  {
    key: 'cl_sii_directory',
    name: 'SII — capa gratuita por industria (100+ trabajadores)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Conectada en el código como capa gratuita de Chile. Cargada y verificada en Prod el 06-10-2026 (autorizada): 10.942 personas jurídicas del SII con 100 o más trabajadores, armadas desde cl_sii_registry sin descargar nada. Recarga cuando se recargue cl_sii_registry.',
    countryCodes: ['CL'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.sii.cl/sobre_el_sii/nominapersonasjuridicas.html',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita chilena por industria: personas jurídicas del SII con 100 o más trabajadores dependientes informados (2024) cuyo código de actividad (6 dígitos) y texto de actividad coinciden. Antes de pagar a Apollo o Lusha, el Agente 1 propone empresas de esta carga, de más a menos trabajadores, según la tabla de actividades → industria aprobada por la dueña (05-10-2026): la misma por división que Argentina y Ecuador, más el cobre (división 04) en Energía y minería, mayoristas de medicamentos e instrumental médico, farmacias y ortopedias en Salud, mayoristas y tiendas de informática y telecomunicaciones en Tecnología, los «fondos y sociedades de inversión» sin industria salvo 25 holdings revisados a mano (Falabella y Cencosud en Comercio, Enel en Energía, Red Salud en Salud…), y Correos de Chile (registrada como telecomunicaciones) en Transporte. Cada empresa llega con su RUT y, desde el 07-10, con sus trabajadores en la ficha del candidato («SII» y el año, estimado oficial, no tamaño confirmado).',
    limitations: [
      'Sólo empresas con 100 o más trabajadores dependientes informados al SII en 2024; las que no informaron trabajadores no aparecen.',
      '«Trabajadores dependientes informados» es un estimado oficial con su año, no el tamaño confirmado.',
      'La industria sale del código de actividad del SII: un holding puede estar registrado con el giro de inversión y no con el de su grupo.',
      'Actividades fuera de la tabla no se proponen: hoteles, restaurantes, medios, investigación, educación (el asistente no tiene industria «Educación»), cultura, deporte y asociaciones.',
      'El SII no publica sitio web ni dirección: las empresas llegan sin dominio.',
      'Empresas del mismo grupo con RUT distinto aparecen por separado (decisión de la dueña).',
      'Snapshot estático — se rearma desde cl_sii_registry cuando éste se recarga.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan representantes, teléfonos ni direcciones.',
    ],
  },
  {
    key: 'cl_res_registry',
    name: 'Registro de Empresas y Sociedades — RUT por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '1.265.085 sociedades cargadas (Ley 20.659, datos.gob.cl). El Agente 1 completa el RUT por nombre en cada corrida.',
    countryCodes: ['CL'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://datos.gob.cl/',
    automationLevel: 'high',
    recommendedUse:
      'Carga del Registro de Empresas y Sociedades de Chile (Ley 20.659, datos.gob.cl): 1.265.085 sociedades constituidas desde 2013, sin EIRL. En cada corrida del Agente 1 completa el RUT por nombre de empresa. El 83,4 % de los nombres es único. RUT seguro sólo cuando exactamente un RUT tiene ese mismo núcleo de nombre; los homónimos quedan como señal y los nombres genéricos nunca se buscan.',
    limitations: [
      'Sólo sociedades constituidas desde 2013 por la Ley 20.659: no incluye grandes empresas antiguas.',
      'No indica si la sociedad sigue activa.',
      'No incluye EIRL.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
    ],
    riskNotes: [
      'Cerca de 1 de cada 6 nombres se repite: esos casos quedan como señal, no como RUT seguro.',
      'Que una empresa no aparezca no significa que no exista (puede ser anterior a 2013).',
    ],
  },
  {
    key: 'cl_chilecompra_ocds',
    name: 'ChileCompra / Mercado Público OCDS',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'connected_post_approval',
    connectionMode: 'offline_signal',
    nextAction:
      'Conectada como señal comercial post-approval. No requiere credenciales. Enriquece metadata.source_enrichment.cl_chilecompra_ocds en candidatos CL con RUT tras aprobación.',
    countryCodes: ['CL'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://datos-abiertos.chilecompra.cl/',
    automationLevel: 'high',
    recommendedUse:
      'Inteligencia comercial B2G en Chile a partir de datos abiertos OCDS de Mercado Público. Permite observar la demanda pública chilena: organismos compradores, montos licitados, rubros por clasificación UNSPSC y proveedores adjudicados cuando la licitación tiene adjudicación. Es una señal de mercado, no un generador de prospectos: no crea cuentas ni candidatos automáticamente y no reemplaza a Tavily, Apollo ni Lusha. Los compradores son entidades públicas; los proveedores privados solo aparecen en adjudicaciones.',
    limitations: [
      'Patrón N+1: el detalle requiere una llamada por proceso.',
      'El listado solo trae ocid y urlTender; los datos ricos viven únicamente en el detalle.',
      'Los compradores públicos no son prospectos privados B2B.',
      'Los proveedores privados solo aparecen en awards de licitaciones adjudicadas.',
      'No incluye website ni contacto comercial confiable del proveedor.',
      'Las clasificaciones UNSPSC requieren mapping sectorial para ser útiles en SellUp.',
      'Volumen alto: miles de procesos por mes.',
      'Rate limits del API OCDS desconocidos.',
    ],
    riskNotes: [
      'No crear cuentas automáticamente desde esta fuente.',
      'No crear candidatos automáticamente desde esta fuente.',
      'Deduplicar por ocid y por RUT, nunca solo por nombre.',
      'Usar exclusivamente como señal B2G de inteligencia de demanda.',
      'Diferenciar del connector ChileCompra legacy con ticket/Clave Única.',
    ],
  },

  // ── República Dominicana ────────────────────────────────────────────────────
  {
    key: 'rd_dgii_bulk',
    name: 'DGII Padrón RNC (República Dominicana)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_post_approval',
    connectionMode: 'offline_signal',
    nextAction:
      'Padrón DGII cargado (493.548 RNC de empresas). En cada corrida del Agente 1 completa el RNC por nombre y es la base de la capa gratuita dominicana por industria, antes de pagar a proveedores. No requiere credenciales.',
    countryCodes: ['DO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://dgii.gov.do/',
    automationLevel: 'high',
    recommendedUse:
      'Padrón de contribuyentes jurídicos (RNC) de la DGII: 493.548 empresas con razón social, estado tributario y actividad económica (texto libre). Dos usos en el Agente 1: (1) número fiscal por nombre en cada corrida (RNC); (2) base de la capa gratuita dominicana por industria (do_dgii_discovery), que desde el 05-10 lee la carga derivada do_dgii_size_registry: empresas activas en la DGII, con actividad incluida en la tabla actividad → industria aprobada por la dueña y con señal de tamaño (Grandes Contribuyentes de la DGII o proveedoras del Estado que no son micro ni pequeñas). Su nombre comercial alimenta además do_dgii_trade_name_registry (RNC por nombre comercial, sólo pista). También valida y enriquece cuentas RD tras la aprobación. No cubre personas físicas (cédula).',
    limitations: [
      'Solo RNC jurídicos (9 dígitos) — cédulas/personas físicas (11 dígitos) fuera de scope',
      'Actividad económica en texto libre DGII — no hay CIIU oficial; la capa gratuita sólo usa las actividades de la tabla aprobada por la dueña',
      'La capa gratuita sólo propone empresas activas con señal de tamaño (listas de la DGII de 2024 o proveedoras del Estado no micro ni pequeñas): no cubre todo el mercado',
      'Snapshot estático — requiere re-carga manual para actualizar',
    ],
    riskNotes: [
      'Las empresas que propone la capa gratuita pasan a revisión humana; no se crean cuentas automáticamente',
      'No usar cédulas/identificadores de 11 dígitos — fuera de scope',
      'Un nombre repetido o genérico no da un RNC seguro; queda como señal',
      'No hay CIIU oficial — no inferir sector únicamente desde actividad económica texto libre',
    ],
  },
  {
    key: 'do_camaratic',
    name: 'Cámara de Comercio y Producción (CAMARATIC)',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_applicable',
    nextAction: 'Directorio web CAMARATIC para consulta manual. Sin API pública. No automatizable en MVP.',
    countryCodes: ['DO'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://camaratic.do/',
    automationLevel: 'manual',
    recommendedUse: 'Directorio de empresas afiliadas a la principal cámara de comercio dominicana. Fuente de empresas activas en RD.',
    limitations: ['Solo miembros afiliados a CAMARATIC', 'Sin API pública'],
  },
  {
    key: 'do_camara_sto_domingo',
    name: 'Cámara de Comercio de Santo Domingo',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_applicable',
    nextAction: 'Directorio web CCSD para consulta manual. Cobertura regional Santo Domingo. Sin API pública confirmada.',
    countryCodes: ['DO'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.ccsd.com.do/',
    automationLevel: 'manual',
    recommendedUse: 'Cámara de comercio regional para zona metropolitana. Directorio de empresas afiliadas en Santo Domingo.',
    limitations: ['Solo afiliados CCSD', 'Sin API — consulta manual'],
  },

  {
    key: 'do_dgcp',
    name: 'DGCP (Dirección General de Contrataciones Públicas RD)',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'connected_post_approval',
    connectionMode: 'offline_signal',
    nextAction:
      'Snapshot parcial 2020–2026 con 53.974 proveedores cargados. Su clasificación MIPYME y su monto adjudicado alimentan la capa gratuita dominicana (do_dgii_size_registry): descarta proveedoras micro y pequeñas y ordena por monto dentro de cada nivel de tamaño. Su archivo público de proveedores (datos abiertos, con correos) da además el dominio corporativo de esas empresas. El post-approval puede usar match local por RNC. No es fuente legal ni tributaria; no reemplaza DGII.',
    countryCodes: ['DO'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://datosabiertos.dgcp.gob.do/datos-abiertos/tablas',
    automationLevel: 'medium',
    recommendedUse: 'Proveedores del Estado dominicano con RNC. Datos desde 2005. Señal de empresa activa con historial contractual B2G en República Dominicana. Portal de datos abiertos OCDS. En la capa gratuita dominicana por industria, aporta la señal de tamaño de las proveedoras que la DGII no lista como grandes o medianas (las micro y pequeñas quedan fuera) y el monto adjudicado para ordenar.',
    limitations: [
      'Solo empresas proveedoras del Estado dominicano — no representa el universo empresarial completo de RD',
      'Cobertura parcial: snapshot 2020–2026 con 53.974 proveedores (partial_snapshot, no complete_snapshot)',
      'No es fuente legal ni tributaria — no valida RNC, no reemplaza DGII',
    ],
    riskNotes: [
      'Miembro Open Contracting Partnership (OCDS) — datos bajo estándares abiertos, riesgo legal bajo',
    ],
  },

  {
    key: 'do_dgii_size_registry',
    name: 'DGII Grandes Contribuyentes + DGCP — capa gratuita por industria con tamaño',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    // SOURCES-DO-SIZE-SIGNAL-1 (05-10): construida; la carga en Producción espera
    // la autorización de la dueña. Hasta entonces la capa gratuita de RD no propone nada.
    nextAction:
      '12.931 empresas cargadas (06-10, autorizada; 1.529 con sitio web desde el correo corporativo declarado a la DGCP). Verificada de punta a punta el 06-10: corrida RD × Tecnología (lote cf765b47) cerró la meta sólo con esta fuente, 9 empresas grandes y medianas a revisión con sitio web y RNC, US$0. Las que no tienen web van a Descartadas y las rescata Claude.',
    countryCodes: ['DO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://dgii.gov.do/app/WebApps/Misc/VerLista?doc=GCL-240110',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita dominicana por industria. Une el padrón DGII (empresas ACTIVAS, actividad según la tabla aprobada por la dueña) con dos señales de tamaño gratuitas: las listas públicas de Grandes Contribuyentes de la DGII (632 grandes nacionales, 7.941 grandes locales y 3.688 medianas, publicadas en 2024) y la clasificación MIPYME de los proveedores del Estado en la DGCP. Ordena: grandes nacionales, grandes locales, medianas y, por último, proveedoras del Estado sin clasificar; dentro de cada nivel, por monto adjudicado. Cada empresa llega con su RNC. Deja fuera a las proveedoras que la DGCP marca como micro o pequeñas (hasta 50 empleados) salvo que la DGII las liste como medianas o grandes.',
    limitations: [
      'Las listas de la DGII son de 2024 y no publican a pequeños ni micro: una empresa nueva o que no está en la lista sólo entra si es proveedora del Estado.',
      'Estar en la lista prueba «mediana o grande», pero no da el número de empleados: el tamaño del candidato queda por validar.',
      'La clasificación de la DGCP es la que declara el proveedor; muchas grandes figuran como «No clasificada».',
      'La industria sale del texto de actividad de la DGII (cortado a 30 caracteres): actividades fuera de la tabla (hoteles, educación, medios, asociaciones) o ambiguas no se proponen.',
      'La DGII no publica sitio web. El dominio sale del correo corporativo declarado a la DGCP y sólo si se parece a la razón social: las empresas que no venden al Estado, o con correo gratuito o de una marca distinta («claro.com.do» para Codetel), llegan sin dominio.',
      'Snapshot estático — requiere recarga para reflejar altas, bajas y nuevas listas.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'Sólo RNC de empresa (9 dígitos): las cédulas de personas físicas de la lista de la DGII nunca se cargan.',
      'Del archivo de proveedores de la DGCP sólo se guarda el dominio: nunca correos, nombres de contacto ni teléfonos.',
    ],
  },
  {
    key: 'do_dgii_trade_name_registry',
    name: 'DGII — RNC por nombre comercial (sólo pista)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Cargada y verificada por lectura en Prod (14.981 nombres comerciales del padrón DGII; dada por buena por la dueña el 14-10-2026). Es respaldo: sólo actúa con candidatas de Apollo, Tavily o Claude, porque las de la capa gratuita ya traen RNC. Cuando la razón social no da un RNC seguro, el Agente 1 busca el nombre de la empresa entre los nombres comerciales del padrón DGII y deja el RNC como pista para revisión.',
    countryCodes: ['DO'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://dgii.gov.do/',
    automationLevel: 'high',
    recommendedUse:
      'Nombres comerciales de las empresas activas del padrón DGII cuyo nombre comercial es distinto de su razón social («CODETEL» → Compañía Dominicana de Teléfonos). Respaldo del RNC por razón social en cada corrida: si el nombre comercial coincide con una sola empresa, su RNC queda como pista (nunca como RNC seguro); si coincide con varias, como pista ambigua.',
    limitations: [
      'Nunca da un RNC seguro: varias empresas pueden operar con el mismo nombre comercial.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
      'Snapshot estático — se deriva del padrón DGII cargado; requiere recarga para reflejar cambios.',
    ],
    riskNotes: ['La pista requiere revisión humana antes de usar el RNC.'],
  },

  {
    key: 'pe_sunat_bulk',
    name: 'SUNAT Padrón RUC Bulk (Descarga masiva)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_post_approval',
    connectionMode: 'offline_signal',
    // SOURCES-CATALOG-COUNTRY-AUDIT-1 (02-10): el snapshot post-approval
    // (peru_sunat_ruc_snapshot) está VACÍO en Producción.
    nextAction:
      'Enrichment legal post-approval conectado. Su snapshot propio está vacío en Producción (peru_sunat_ruc_snapshot = 0 filas, verificado el 02-10), así que desde el 02-10 la confirmación lee también el mismo padrón cargado aparte (pe_sunat_registry, 867.359 sociedades activas y habidas): encontrar el RUC ahí lo confirma sin llamar a Migo.',
    countryCodes: ['PE'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'http://www2.sunat.gob.pe/padron_reducido_ruc.zip',
    automationLevel: 'high',
    recommendedUse: 'Descarga masiva del Padrón Reducido RUC. 11–14M registros: RUC, razón social, estado contribuyente, condición domicilio, UBIGEO. Sin auth. Complementar con pe_sunat para enriquecimiento CIIU individual. El RUC por nombre dentro de cada corrida no usa esta carga sino pe_sunat_registry (sociedades activas y habidas).',
    limitations: [
      'Padrón reducido no incluye actividad CIIU — usar consulta SOL individual para obtener sector',
      'Incluye personas naturales con RUC; filtrar por tipo de contribuyente para empresas jurídicas',
      'ZIP ~387 MB; actualización variable — verificar fecha del archivo antes de procesar',
    ],
    riskNotes: [
      'Filtrar estado: ACTIVO antes de prospectar',
      'Amparado por Resolución de Superintendencia N° 304-2024/SUNAT — uso público permitido',
    ],
  },
  {
    key: 'pe_sunat_registry',
    name: 'SUNAT — RUC por nombre (sociedades activas y habidas)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Recargado el 06-10-2026 (autorizado): 871.198 sociedades (RUC 20) del padrón reducido de SUNAT, de ellas 862.987 activas y habidas hoy con tipo de contribuyente y actividad CIIU Rev. 4, y 357.818 con trabajadores del Padrón RUC abierto (corte 2026-09) para el filtro de tamaño. El Agente 1 completa el RUC por nombre en cada corrida, junto con sus alias (pe_sunat_name_alias). Recarga (mensual, con autorización): bajar padron_reducido_ruc.zip (www2.sunat.gob.pe), PadronRUC_AAAAMM.zip (datosabiertos.gob.pe, desde el navegador: el portal bloquea las descargas por terminal) y entidades_contratantes.csv (conosce.osce.gob.pe); correr scripts/source-catalog/run-pe-sunat-sources-etl.ts --apply --prune --only=directory, luego --only=alias y --only=registry (estas dos con SELLUP_ALLOW_LARGE_SOURCE_IMPORT=true y SELLUP_CONFIRMED_SOURCE_KEY=<fuente>). --prune quita lo que el archivo ya no trae.',
    countryCodes: ['PE'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'http://www2.sunat.gob.pe/padron_reducido_ruc.zip',
    automationLevel: 'high',
    recommendedUse:
      'Carga separada del padrón reducido de SUNAT con 867.359 sociedades (RUC 20) activas y habidas. En cada corrida del Agente 1 completa el RUC por nombre de empresa: prueba el nombre tal cual, sin restos de la web, la parte antes del guion, con o sin «del Perú» y, en entidades públicas, sin «de/del». RUC seguro sólo cuando exactamente un RUC tiene ese nombre; un nombre de una sola palabra sólo si la sociedad informa 50 o más trabajadores. Con la recarga, los trabajadores informados por SUNAT llegan al filtro de tamaño junto con el RUC.',
    limitations: [
      'Sólo sociedades y entidades (RUC 20) activas y habidas: no incluye personas naturales con negocio (RUC 10).',
      'El padrón reducido no trae actividad ni tamaño; los trae el Padrón RUC abierto (datos abiertos), que se cruza por RUC al recargar.',
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
      'Una marca que no aparece en la razón social ni en su alias (Backus, Movistar, KFC) no encuentra RUC.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas.',
    ],
    riskNotes: [
      'Un nombre repetido o genérico no da un RUC seguro; queda como señal.',
      'Un 0 en trabajadores no significa empresa pequeña: hay grupos que declaran la planilla en otra razón social.',
    ],
  },
  {
    key: 'pe_sunat_name_alias',
    name: 'SUNAT + OECE — alias de nombre para el RUC (Perú)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Cargada el 06-10-2026 (autorizado): claves de nombre extra de unas 49.000 sociedades (alias tras « - » del padrón de SUNAT, entidades públicas sin «de/del» y 3.164 entidades contratantes del OECE). Un alias nunca usa el nombre propio de otra sociedad (recarga con esa regla: 70.749 claves). Recarga (mensual, con autorización): bajar padron_reducido_ruc.zip (www2.sunat.gob.pe), PadronRUC_AAAAMM.zip (datosabiertos.gob.pe, desde el navegador: el portal bloquea las descargas por terminal) y entidades_contratantes.csv (conosce.osce.gob.pe); correr scripts/source-catalog/run-pe-sunat-sources-etl.ts --apply --prune --only=directory, luego --only=alias y --only=registry (estas dos con SELLUP_ALLOW_LARGE_SOURCE_IMPORT=true y SELLUP_CONFIRMED_SOURCE_KEY=<fuente>). --prune quita lo que el archivo ya no trae.',
    countryCodes: ['PE'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://conosce.osce.gob.pe/',
    automationLevel: 'high',
    recommendedUse:
      'Claves de nombre extra para encontrar el RUC de la MISMA sociedad del padrón: SUNAT guarda razón social y nombre conocido juntos («LECHE GLORIA SOCIEDAD ANONIMA - GLORIA S.A.», «… - DIRESA CALLAO») y abrevia a las entidades públicas («MUNICIPALIDAD DISTRITAL USQUIL»); el listado de entidades contratantes del OECE trae sus nombres completos. Medido el 06-10-2026 con 182 empresas peruanas reales: con alias y variantes 76 tienen RUC seguro, frente a 57 sólo con el padrón.',
    limitations: [
      'Sólo apunta a sociedades y entidades activas y habidas del padrón de SUNAT.',
      'No guarda alias de sindicatos, consorcios, juntas ni asociaciones de cesantes o trabajadores.',
      'Snapshot estático — se recarga junto con el padrón.',
    ],
    riskNotes: [
      'Un alias compartido por varias sociedades da una señal, nunca un RUC seguro.',
    ],
  },
  {
    key: 'pe_sunat_directory',
    name: 'Padrón RUC abierto de SUNAT — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Cargada el 06-10-2026 (autorizado): 3.069 sociedades y entidades activas y habidas con 200 o más trabajadores informados (Padrón RUC abierto de SUNAT, corte 2026-09, × padrón reducido). Capa gratuita de Perú: el Agente 1 propone de aquí antes de pagar a proveedores. 1.ª corrida (Salud, 06-10): 52 propuestas con RUC, todas sin web ⇒ dependen del rescate para encontrar su sitio. Las municipalidades llevan su web oficial del RENAMU del INEI (datos abiertos, ODbL; dominio que nombra al distrito o la provincia, nunca gob.pe genérico ni correo gratuito): 169 de las 655 entidades de Gobierno (recarga autorizada 07-10). Se ofrecen primero las que traen web oficial y después el resto, cada grupo de más a menos trabajadores (Perú × Gobierno 07-10: por trabajadores las 49 primeras eran UGEL y ministerios sin web). Recarga (mensual, con autorización): bajar padron_reducido_ruc.zip (www2.sunat.gob.pe), PadronRUC_AAAAMM.zip (datosabiertos.gob.pe, desde el navegador: el portal bloquea las descargas por terminal) y entidades_contratantes.csv (conosce.osce.gob.pe); correr scripts/source-catalog/run-pe-sunat-sources-etl.ts --apply --prune --only=directory --renamu=<Base-Datos_AAAA.csv del RENAMU>, luego --only=alias y --only=registry (estas dos con SELLUP_ALLOW_LARGE_SOURCE_IMPORT=true y SELLUP_CONFIRMED_SOURCE_KEY=<fuente>). --prune quita lo que el archivo ya no trae.',
    countryCodes: ['PE'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.datosabiertos.gob.pe/dataset/padr%C3%B3n-ruc-superintendencia-nacional-de-aduanas-y-de-administraci%C3%B3n-tributaria-sunat',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita peruana por industria: sociedades y entidades (RUC 20) ACTIVAS y HABIDAS que SUNAT informa con 200 o más trabajadores en su Padrón RUC abierto (datos abiertos, licencia ODC-BY). Antes de pagar a Apollo o Lusha, el Agente 1 propone empresas de esta carga según la tabla CIIU Rev. 4 → industria (la misma por división que Argentina, más informática del comercio en Tecnología y farmacias en Salud), de más a menos trabajadores. Cada empresa llega con su RUC, su razón social del padrón reducido y, desde el 07-10, con sus trabajadores en la ficha del candidato («SUNAT 2026», estimado oficial con su año, no tamaño confirmado).',
    limitations: [
      'Sólo sociedades y entidades con 200 o más trabajadores informados: SUNAT no informa trabajadores en el 59 % de las sociedades activas, que no aparecen.',
      'La industria sale de la tabla CIIU: actividades fuera de la tabla (hoteles, restaurantes, medios, educación, asociaciones) no se proponen.',
      'Los mayoristas de medicamentos no se distinguen en la CIIU internacional y quedan en Retail.',
      'SUNAT no publica sitio web: sólo las municipalidades llegan con dominio (RENAMU); hospitales, empresas y demás entidades llegan sin él y dependen del rescate.',
      'Snapshot estático — el padrón se publica cada mes y requiere recarga.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan dirección, teléfono ni representantes.',
    ],
  },
  {
    key: 'pe_sunat',
    name: 'SUNAT Padrón RUC',
    sellupUse: 'validation_only',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Consulta web individual RUC para verificación tributaria, no discovery masivo',
    countryCodes: ['PE'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'validation_only',
    type: 'official_registry',
    url: 'https://e-consultaruc.sunat.gob.pe/',
    automationLevel: 'medium',
    recommendedUse: 'Fuente principal en Perú. Padrón RUC con razón social, estado activo, actividad CIIU.',
    limitations: ['Sin API oficial para consulta masiva', 'Solo datos tributarios básicos'],
    riskNotes: ['Verificar estado: Activo antes de prospectar'],
  },
  {
    key: 'pe_seace',
    name: 'OSCE / SEACE (Contrataciones del Estado)',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Señal B2G futura — requiere validación de acceso a datos abiertos OSCE/SEACE',
    countryCodes: ['PE'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.seace.gob.pe/',
    automationLevel: 'high',
    recommendedUse: 'Discovery de proveedores del Estado peruano. Señal de empresa activa con historial B2G.',
    limitations: ['Solo empresas que contratan con el Estado'],
  },
  {
    key: 'pe_produce',
    name: 'PRODUCE Manufactura',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_connected',
    nextAction: 'Descartada (14-10-2026): sin API ni descarga confirmada; Perú ya está cubierto por el padrón de SUNAT (RUC, actividad y trabajadores) cargado. No se conecta.',
    countryCodes: ['PE'],
    sectors: ['manufactura', 'manufacturing', 'industria', 'industrial', 'produccion', 'production', 'planta'],
    priority: 'P1',
    operationalStatus: 'discarded_paid_or_tos',
    type: 'public_dataset',
    url: 'https://www.gob.pe/produce',
    automationLevel: 'medium',
    recommendedUse: 'Discovery en sector manufactura peruano. Padrones y estadísticas de empresas manufactureras.',
    limitations: ['Solo sector manufactura'],
  },

  {
    key: 'pe_migo_api',
    name: 'Migo API Perú RUC Lookup',
    sellupUse: 'validation_only',
    aiFlowStatus: 'eligible_not_connected',
    connectionMode: 'not_connected',
    nextAction:
      'Clave guardada y probada el 01-07 (el panel la muestra conectada). Respaldo DE PAGO del enriquecimiento posterior a la aprobación: sólo se consulta cuando SUNAT no confirma el RUC (no está en el padrón de sociedades activas y habidas).',
    countryCodes: ['PE'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'connection_required',
    type: 'commercial_provider',
    url: 'https://docs.migo.pe',
    automationLevel: 'high',
    recommendedUse:
      'Consulta privada bajo demanda para validar RUC peruano, razón social, estado del contribuyente, condición de domicilio y dirección. No devuelve CIIU ni actividad económica en el endpoint validado (spike real Perú.3N-R). No usar como fuente sectorial ni para discovery. Puede ser redundante frente a SUNAT Padrón Reducido para estado/condición.',
    limitations: [
      'No útil para CIIU/actividad económica según spike real Perú.3N-R (MIGO_NOT_USEFUL_FOR_CIIU)',
      'No usar como fuente sectorial ni como discovery',
      'Puede ser redundante frente a SUNAT Padrón Reducido para estado/condición',
      'API privada de tercero — requiere plan de pago',
      'Depende de disponibilidad y ToS de Migo API',
    ],
    riskNotes: [
      'Evaluar ToS y costos antes de usar en producción',
      'No exponer API key en frontend ni logs',
      'Validar rate limits del plan contratado',
      'No almacenar datos de representantes legales ni domicilio fiscal',
    ],
  },

  // ── Ecuador ─────────────────────────────────────────────────────────────────
  {
    key: 'ec_scvs',
    name: 'SCVS / Supercias Ecuador',
    // Estado operativo real (EC-SCVS): snapshot productivo cargado + adapter de
    // enrichment conectado. Existe política oficial de expansión limitada
    // manual-controlada (EC-SCVS-18, docs/source-catalog/ec-scvs-limited-expansion-policy.md):
    // un operador humano puede ejecutar lotes limitados bajo esa política. NO
    // implica generación live automática NI expansión completa. Enrichment
    // post-discovery vía el adapter `ln`.
    sellupUse: 'enrichment',
    aiFlowStatus: 'limited_manual_expansion',
    connectionMode: 'backend_connected',
    nextAction:
      'Ejecutar lote limitado bajo política oficial de expansión limitada manual (docs/source-catalog/ec-scvs-limited-expansion-policy.md). Desde SOURCES-EC-CLOSE-1 el RUC por nombre de cada corrida busca primero en ec_scvs_registry (sólo activas, con empleados) y ec_sri_registry; este snapshot de julio queda como último recurso, y un nombre de una sola palabra sólo da una pista.',
    countryCodes: ['EC'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'validated',
    type: 'official_registry',
    url: 'https://www.supercias.gob.ec/',
    automationLevel: 'medium',
    recommendedUse:
      'Registro de compañías ecuatorianas de la Superintendencia de Compañías: 339.960 compañías cargadas en SellUp (razón social, objeto social, representante legal). En cada corrida del Agente 1 completa el RUC por nombre de empresa sobre ese snapshot ya cargado; no consulta SCVS en cada búsqueda. Los homónimos quedan como señal y los nombres genéricos nunca se buscan. Ampliar la carga sigue la política de lotes limitados.',
    limitations: [
      'Solo empresas obligadas a reportar a Supercias',
      'Excluye microempresas',
      'El RUC por nombre sólo encuentra compañías que ya están en el snapshot cargado',
      'Mezcla compañías activas e inactivas y no trae empleados: por eso va al final de la cadena (p. ej. «MOVISTAR S.A.» es otra compañía, inactiva, no Otecel).',
    ],
  },
  {
    key: 'ec_scvs_directory',
    name: 'Directorio × Ranking SCVS — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Capa gratuita de Ecuador. Cargadas 2.041 compañías activas con 100+ empleados (recarga autorizada 06-10, SOURCES-EC-CLOSE-1, «como Chile»; antes 1.082 con 200+), 86 con el dominio declarado en SERCOP 2025-2026. Próxima recarga: con el siguiente ranking anual. Desde SOURCES-EC-PUBLIC-ENTITIES-1 (07-10) también ofrece, en Gobierno y Salud, entidades públicas del SRI elegidas por tipo (~226: nacionales, provincias, municipios grandes, universidades públicas y hospitales grandes); el conteo oficial de servidores (SIITH, Ministerio del Trabajo) está bloqueado desde fuera de Ecuador.',
    countryCodes: ['EC'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.supercias.gob.ec/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita ecuatoriana por industria: compañías ACTIVAS del directorio de la Superintendencia de Compañías que en su último año del ranking empresarial declaran 100 o más empleados. Antes de pagar a Apollo o Lusha, el Agente 1 propone empresas de esta carga según la tabla CIIU → industria v2 (la misma por división que Argentina, más farmacias y distribuidoras de medicamentos y equipo médico en Salud, y mayoristas y tiendas de computadoras, programas informáticos y telecomunicaciones en Tecnología). Cada empresa llega con su RUC, con sus empleados en la ficha del candidato desde el 07-10 («Supercias» y el año, estimado oficial) y, si lo declaró en SERCOP y se parece a su razón social, con su dominio. No vuelve a proponer lo que SellUp ya tiene como candidata o descartó de forma definitiva; un descarte por falta de web vuelve sólo si ahora hay dominio.',
    limitations: [
      'Sólo compañías que reportan a la Superintendencia de Compañías: no incluye bancos, aseguradoras supervisadas por otra entidad, entidades públicas ni personas naturales.',
      'Sólo compañías con 100 o más empleados declarados en su último estado financiero: las que no presentaron balance no aparecen.',
      'Los empleados son los declarados por la compañía en su estado financiero; son un estimado con su año, no el tamaño confirmado.',
      'La industria sale de la tabla CIIU: actividades fuera de la tabla (hoteles, restaurantes, medios, educación, asociaciones) no se proponen.',
      'El directorio no publica sitio web: sólo llega dominio cuando la compañía lo declaró en SERCOP (≈4 % de las 2.041); el resto llega sin web y puede terminar en Descartadas por falta de dominio.',
      'Snapshot estático — requiere recarga para reflejar altas, bajas y nuevos balances.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan representante legal, teléfono ni dirección del directorio.',
    ],
  },
  {
    key: 'ec_scvs_registry',
    name: 'SCVS — compañías activas con empleados (RUC y tamaño por nombre)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Primera fuente de RUC de Ecuador en cada corrida (SOURCES-EC-CLOSE-1). Verificado en Prod el 14-10-2026: 182.941 compañías activas (RUC distintos) y 14.049 alias y siglas en ec_scvs_alias_registry. La tabla tiene además 24.841 filas duplicadas (mismo RUC y nombre) que dejó la primera carga del 06-10: no cambian el resultado y su limpieza espera autorización.',
    countryCodes: ['EC'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.supercias.gob.ec/',
    automationLevel: 'high',
    recommendedUse:
      'Directorio de compañías × ranking empresarial de la Superintendencia de Compañías, SIN corte de tamaño: todas las compañías ACTIVAS con RUC de sociedad (182.941), 158.100 con los empleados declarados en su último año. A cualquier empresa de Apollo, Tavily o Claude le da su RUC por nombre y, con un RUC seguro, su tamaño oficial al gate ICP por el mismo camino que el SII de Chile: micro y pequeñas se descartan. Incluye la sigla que trae la razón social («… S.A. CONECEL», «(DIFARE)») como segundo nombre (ec_scvs_alias_registry), y el nombre sin la sigla final («FARMACIAS CUXIBAMBA FARMACUX» → «FARMACIAS CUXIBAMBA»). Si Apollo nombra a la empresa con el país al final («Dibeal Ecuador», «Servident Ec») y no hay RUC seguro, se busca otra vez sin él.',
    limitations: [
      'Sólo compañías de la Superintendencia de Compañías: bancos, cooperativas, entidades públicas y fundaciones están en ec_sri_registry.',
      'Los empleados son los declarados en el estado financiero: un estimado oficial con su año, nunca el tamaño confirmado; sólo viajan con un RUC seguro.',
      'Un nombre de una sola palabra («Pronaca») sólo es RUC seguro si la única compañía que lo lleva declara 200 o más empleados; si no, queda como pista.',
      'Sin coincidencias aproximadas: el núcleo del nombre (o la sigla) debe coincidir exactamente.',
    ],
    riskNotes: [
      'No se guardan representante legal, teléfono ni dirección.',
    ],
  },
  {
    key: 'ec_sri_registry',
    name: 'SRI — catastro de RUC (entidades públicas, bancos y nombre comercial)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Segunda fuente de RUC de Ecuador, después de ec_scvs_registry (SOURCES-EC-CLOSE-1). Cargado el catastro del SRI (archivos por provincia de enero de 2025): 108.778 sociedades activas + 77.148 nombres comerciales en ec_sri_trade_name_registry (verificado en Prod el 14-10-2026). Desde SOURCES-EC-PUBLIC-ENTITIES-1 sus entidades públicas también alimentan la capa gratuita de Gobierno y Salud. Desde SOURCES-EC-GOV-HEAD-ONLY-1 (07-10, decisión A de la dueña) una entidad pública CABEZA encontrada por RUC (ministerio, prefectura, municipio grande, universidad pública, hospital grande) llega al filtro de tamaño como «200+» (regla por tipo, sin conteo oficial de servidores), y una web .gob/.edu de Ecuador que llega por Tavily sin RUC o con RUC de una dependencia o entidad chica (portales, juntas parroquiales, municipios chicos) se queda fuera por tamaño. Las universidades y colegios privados con .edu.ec no cambian.',
    countryCodes: ['EC'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.sri.gob.ec/datasets',
    automationLevel: 'high',
    recommendedUse:
      'Datos abiertos del Servicio de Rentas Internas: contribuyentes ACTIVOS con RUC de sociedad privada o pública. Da el RUC por nombre de lo que la Superintendencia no registra: municipios, prefecturas y juntas parroquiales (en forma canónica: «Municipio de Celica» = «GOBIERNO AUTONOMO DESCENTRALIZADO MUNICIPAL DEL CANTON CELICA»), ministerios, hospitales (en forma corta: «Hospital Pablo Arturo Suárez» = «HOSPITAL PROVINCIAL GENERAL PABLO ARTURO SUAREZ»), universidades, empresas públicas, bancos, cooperativas y fundaciones. Además hasta 3 marcas por RUC, las que más establecimientos usan («SUPERMAXI», «AKI» → Corporación Favorita; «MI COMISARIATO» → El Rosado; «NETLIFE» → Megadatos), como otros nombres (ec_sri_trade_name_registry). En el rescate con Claude de Ecuador, una web que es exactamente esa marca o sigla oficial del mismo RUC cuenta como verificada (netlife.ec, claro.com.ec), y una que es la primera palabra propia de la razón social (huawei.com) llega como inferida.',
    limitations: [
      'El nombre comercial es una pista: sólo da RUC seguro si la empresa es grande según la Superintendencia (200+ empleados).',
      'Nombres públicos genéricos que se repiten («GAD PARROQUIAL SAN JOSE», «CENTRO DE SALUD B») dan varios RUC y quedan como pista.',
      'Archivos publicados en enero de 2025: altas posteriores no aparecen hasta una recarga.',
      'Personas naturales nunca se cargan (su RUC es su cédula).',
      'Los nombres comerciales que son un código (RUC, cédula, fecha, número de chasis) no se cargan.',
    ],
    riskNotes: [
      'Universidades, organismos públicos, municipios y fundaciones SÍ se cargan: también son clientes de UBITS.',
      'No se guarda dirección, teléfono, correo ni representante.',
    ],
  },
  {
    key: 'ec_sercop',
    name: 'SERCOP (Compras Públicas Ecuador)',
    // Clasificación (EC-SOURCES-21): SERCOP (Servicio Nacional de Contratación
    // Pública) es la autoridad nacional de compras públicas del Ecuador. Sus
    // registros son específicos de proveedores del Estado — NO es un registro
    // societario/registral base del mercado general (ese rol lo cubre ec_scvs,
    // única fuente operativa de enrichment de Ecuador bajo expansión limitada
    // manual). Su rol natural en SellUp sería señal comercial complementaria de
    // contratación pública, aún NO conectada y sin diseño de integración.
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'pending_integration_design',
    connectionMode: 'not_connected',
    nextAction:
      'Diseñar integración como señal complementaria de contratación pública. No es fuente registral base — ec_scvs (SCVS/Supercias) es la única fuente operativa de enrichment de Ecuador.',
    countryCodes: ['EC'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.sercop.gob.ec/',
    automationLevel: 'high',
    recommendedUse:
      'Señal comercial complementaria B2G: identificar empresas ecuatorianas que participan/contratan con el Estado a través del Sistema Oficial de Contratación Pública (SOCE). No es fuente registral base ni de validación societaria — complementa, no reemplaza, a SCVS/Supercias. No conectada.',
    limitations: [
      'Cubre solo proveedores/contratistas del Estado ecuatoriano — no el mercado general.',
      'No es registro societario ni fuente registral base (ese rol lo cubre SCVS/Supercias).',
      'No conectada — requiere diseño de integración antes de cualquier uso automático.',
    ],
  },
  {
    key: 'ec_ekos',
    name: 'EKOS Ecuador',
    // Clasificación (EC-SOURCES-21): EKOS (Ekos Negocios) es un medio/editorial
    // privado de negocios (noticias, rankings, contenido comercial), NO un
    // registro oficial. Su rol potencial sería señal editorial/directorio, pero
    // requiere validación de uso, cobertura, términos y legalidad antes de
    // considerar cualquier diseño de integración. NO es fuente operativa.
    sellupUse: 'contextual_signal',
    aiFlowStatus: 'requires_validation',
    connectionMode: 'not_connected',
    nextAction:
      'Descartada (14-10-2026): directorio editorial privado, no oficial, con términos y cobertura sin validar; Ecuador ya está cerrado con SCVS, SRI y su capa gratuita. No se conecta.',
    countryCodes: ['EC'],
    sectors: ['manufactura', 'tecnologia', 'agronegocio', 'servicios'],
    priority: 'P1',
    operationalStatus: 'discarded_paid_or_tos',
    type: 'commercial_provider',
    url: 'https://www.ekosnegocios.com/',
    automationLevel: 'medium',
    recommendedUse:
      'Fuente privada editorial/directorio de negocios (rankings, contenido comercial). Señal futura potencial — no oficial. Requiere validación de uso, cobertura, términos y legalidad antes de cualquier integración. No conectada, no operativa.',
    limitations: [
      'Fuente comercial/editorial de tercero — no es registro oficial.',
      'Cobertura parcial del mercado ecuatoriano.',
      'Requiere validación de uso, cobertura, términos y legalidad antes de integrar.',
      'No conectada — no operativa.',
    ],
  },

  // ── Guatemala ───────────────────────────────────────────────────────────────
  {
    key: 'gt_camara_comercio',
    name: 'Cámara de Comercio de Guatemala',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_applicable',
    nextAction: 'Usar como referencia manual para investigación de empresas y contexto local. Sin conexión automática disponible.',
    countryCodes: ['GT'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.camaracomercio.com.gt/',
    automationLevel: 'manual',
    recommendedUse: 'Directorio de empresas afiliadas a la Cámara. Identificar empresas activas en Guatemala.',
    limitations: ['Solo empresas afiliadas', 'Sin API — consulta manual o directorio web'],
  },
  {
    key: 'gt_rgae_proveedores',
    name: 'RGAE Guatemala — Registro de Proveedores del Estado (MINFIN)',
    sellupUse: 'commercial_signal',
    // Desde SOURCES-GT-HN-BY-NAME-1 (autorizado por la dueña el 30-09) el
    // Agente 1 usa este snapshot para el NIT por nombre en cada corrida.
    // sellupUse se mantiene en commercial_signal: el rol que deriva el
    // search-strategy-builder no cambia (cero cambio de comportamiento).
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '6.245 Sociedades con NIT cargadas en el snapshot 2025, 0 duplicados. SOURCES-GT-CLOSE-1: sus filas entran también en el registro unido gt_nit_registry, que el Agente 1 consulta primero; este snapshot queda como respaldo del NIT por nombre en cada corrida del Agente 1; un nombre repetido sólo queda como señal para revisión humana. El cargador rechazaba los NIT con dígito verificador K (~1 de cada 11): corregido para la próxima recarga.',
    countryCodes: ['GT'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'partial_snapshot',
    type: 'procurement',
    url: 'https://www.minfin.gob.gt/',
    automationLevel: 'low',
    recommendedUse:
      'Registro de proveedores del Estado de Guatemala (RGAE, Registro General de Adquisiciones del Estado, MINFIN): snapshot 2025 con 6.245 Sociedades y NIT normalizado. En cada corrida del Agente 1 completa el NIT por nombre de empresa. Reglas conservadoras: NIT seguro sólo cuando exactamente un NIT tiene ese mismo núcleo de nombre; si varios NIT comparten el nombre queda como señal; los nombres genéricos nunca se buscan. Sólo cubre sociedades proveedoras del Estado.',
    limitations: [
      'Sólo cubre sociedades inscritas como proveedoras del Estado (B2G): una empresa que nunca vendió al Estado no aparece.',
      'No valida identidad fiscal ante la SAT (Superintendencia de Administración Tributaria) — el NIT es el que publica el RGAE.',
      'No reemplaza el Registro Mercantil de Guatemala.',
      'Filtro deliberado a TIPO_PROVEEDOR = Sociedades — no incluye personas individuales ni otros tipos de proveedor.',
      'Snapshot de un solo año (2025) — no refleja altas/bajas posteriores del registro.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
      'No crea cuentas ni candidatos por sí sola: sólo completa el NIT de empresas que el Agente 1 ya encontró.',
      'Ingesta manual desde XLSX local — sin API ni recarga automática.',
    ],
    riskNotes: [
      'Nombres repetidos (homónimos) quedan como señal, nunca como NIT seguro.',
      'Los nombres genéricos nunca se buscan.',
      'Revisión humana requerida en todos los registros del snapshot.',
      'Snapshot de fuente oficial pública (MINFIN) — riesgo legal bajo.',
      'Recarga requiere descarga manual del XLSX y --confirm-gt-rgae-snapshot-write.',
    ],
  },

  // ── Honduras ────────────────────────────────────────────────────────────────
  {
    key: 'hn_ccic',
    name: 'Cámara de Comercio e Industrias de Cortés',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_applicable',
    nextAction: 'Usar como referencia manual para investigación de empresas y contexto local. Sin conexión automática disponible.',
    countryCodes: ['HN'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.ccic.hn/',
    automationLevel: 'manual',
    recommendedUse: 'Cámara de comercio regional. Directorio de empresas en zona industrial de Cortés.',
    limitations: ['Solo empresas afiliadas CCIC', 'Zona geográfica limitada (Cortés)', 'Cobertura fragmentada — no equivale a registro fiscal RTN', 'Sin API pública ni bulk estructurado confirmado'],
  },
  {
    key: 'hn_ccit',
    name: 'Cámara de Comercio e Industrias de Tegucigalpa',
    sellupUse: 'manual_reference',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_applicable',
    nextAction: 'Usar como referencia manual para investigación de empresas y contexto local. Sin conexión automática disponible.',
    countryCodes: ['HN'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'manual_signal_only',
    type: 'industry_association',
    url: 'https://www.ccit.hn/',
    automationLevel: 'manual',
    recommendedUse: 'Cámara de comercio regional. Directorio de empresas en capital hondureña.',
    limitations: ['Solo empresas afiliadas CCIT', 'Zona geográfica limitada (Tegucigalpa)', 'Cobertura fragmentada — no equivale a registro fiscal RTN', 'Sin API pública ni bulk estructurado confirmado'],
  },
  {
    key: 'hn_ocds_rtn_registry',
    name: 'ONCAE + SEFIN (OCDS) — RTN por nombre (personas jurídicas proveedoras del Estado)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-HN-CLOSE-1: RECARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña) con el núcleo nuevo: 6.195 personas jurídicas cargadas (6.010 con nombre único, 199 con la marca «*MIPYME*»; antes el 23 % conservaba la forma societaria, «PUBLICITY S DE RL») + 1.712 alias (hn_rtn_name_alias). Verificado por lectura: Ficohsa, Banhcafe, Lacthosa, Hondutel, UNAH, Nestlé Hondureña, Grupo Jaremar y La Colonia dan su RTN. Recarga: extract-hn-ocds-parties.py sobre los JSONL anuales de data.open-contracting.org (publicaciones 122 y 123) y scripts/source-catalog/run-hn-sources-etl.ts --apply --only=registry y luego --only=alias.',
    countryCodes: ['HN'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://data.open-contracting.org/en/publication/122',
    automationLevel: 'high',
    recommendedUse:
      'RTN por nombre de Honduras en cada corrida del Agente 1, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). Publicaciones OCDS de Honduras en el registro de Open Contracting (CC BY 4.0): ONCAE / HonduCompras y SEFIN / SIAFI 2018-2026; una fila por RTN de PERSONA JURÍDICA. El nombre se limpia por su estructura (la forma societaria escrita de cualquier manera, también cortada: «S DE RL», «SA DE CV», «S.U. DE R.L.», «… DE HOND»), con alias (sigla entre paréntesis, nombre comercial tras la forma, otros nombres del mismo RTN, sigla de la CNBS) y variantes del candidato (con o sin «(de) Honduras», «Hondureña», clave de alcaldía o secretaría). RTN seguro sólo cuando exactamente un RTN tiene esa clave; un nombre de una sola palabra necesita que la web lo confirme. Con 105 nombres reales: 53 con RTN seguro (antes 31). Si HonduCompras marcó a la empresa como «*MIPYME*» en los últimos 3 años, el filtro de tamaño la descarta (hasta 150 personas, bajo el umbral 200).',
    limitations: [
      'Sólo quienes han participado en compras públicas: una empresa que no aparece no significa que no exista (Tigo, Claro, Diunsa, Walmart, Gildan, Hanes no están).',
      'Las entidades públicas casi nunca están: ONCAE las publica con un código propio, no con su RTN (sólo unas 10 que también venden al Estado, como Hondutel o la UNAH).',
      'Persona jurídica = 14 dígitos con un 9 en la quinta posición; el RTN de una persona natural lleva ahí su año de nacimiento y nunca se guarda (tampoco cédulas ni pasaportes).',
      'Sin tamaño oficial de lo grande: la única señal es la marca «*MIPYME*» (Ley MIPYME: hasta 150 personas).',
    ],
    riskNotes: [
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
      'Algunas empresas tienen dos RTN en la fuente (p. ej. Corporación Dinant 0801… y 0810…): quedan como pista, nunca como RTN seguro.',
    ],
  },
  {
    key: 'hn_contrataciones_abiertas',
    name: 'Portal de Contrataciones Abiertas Honduras',
    sellupUse: 'commercial_signal',
    // Desde SOURCES-GT-HN-BY-NAME-1 (autorizado por la dueña el 30-09) el
    // Agente 1 usa este snapshot para el RTN por nombre en cada corrida.
    // sellupUse se mantiene en commercial_signal: el rol que deriva el
    // search-strategy-builder no cambia (cero cambio de comportamiento).
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '72 proveedores con RTN cargados en el snapshot piloto 2024. Ahora es el respaldo: el RTN por nombre en cada corrida usa primero «ONCAE + SEFIN (OCDS) — RTN por nombre» (hn_ocds_rtn_registry); los nombres repetidos quedan como señal para revisión humana.',
    countryCodes: ['HN'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'partial_snapshot',
    type: 'procurement',
    url: 'https://oncae.gob.hn/',
    automationLevel: 'low',
    recommendedUse:
      'Proveedores adjudicados del Estado de Honduras publicados por ONCAE (OCDS) vía OCP Data Registry: snapshot piloto 2024 con 72 proveedores con RTN válido. En cada corrida del Agente 1 completa el RTN por nombre de empresa. Reglas conservadoras: RTN seguro sólo cuando exactamente un RTN tiene ese mismo núcleo de nombre; si varios RTN comparten el nombre queda como señal; los nombres genéricos nunca se buscan. Cobertura muy baja: sólo proveedores del piloto.',
    limitations: [
      'Cobertura muy baja: sólo 72 proveedores del piloto 2024, no todo el universo anual.',
      'Sólo proveedores adjudicados del Estado (B2G): una empresa que nunca vendió al Estado no aparece.',
      'No valida identidad fiscal ante el SAR Honduras — el RTN es el que publica la fuente.',
      'No reemplaza el Registro Mercantil de Honduras.',
      'Puede mezclar personas naturales y jurídicas.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
      'No crea cuentas ni candidatos por sí sola: sólo completa el RTN de empresas que el Agente 1 ya encontró.',
    ],
    riskNotes: [
      'RTN de personas naturales pueden aparecer mezclados con personas jurídicas.',
      'Nombres repetidos (homónimos) quedan como señal, nunca como RTN seguro.',
      'Los nombres genéricos nunca se buscan.',
      'Fuente pública vía OCP Data Registry — verificar disponibilidad antes de recargar.',
    ],
  },

  {
    key: 'hn_honducompras_directory',
    name: 'Proveedores del Estado de Honduras (HonduCompras + SIAFI) — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-HN-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña): 1.272 personas jurídicas (441 con web de su correo corporativo; 141 dominios de grupo o bufete compartidos descartados) de 6.199 con RTN (fuera 3.022 poco relevantes, 1.584 sin industria dominante, 273 sin contrato propio, 35 consorcios y 13 entidades públicas). Carga: scripts/source-catalog/run-hn-sources-etl.ts --apply --only=directory.',
    countryCodes: ['HN'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://data.open-contracting.org/en/publication/122',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita hondureña por industria: personas jurídicas a las que el Estado contrató (ONCAE / HonduCompras y SEFIN / SIAFI, datos abiertos OCDS 2018-2026, CC BY 4.0). La industria sale de lo que venden al Estado: el código UNSPSC de los artículos (la misma tabla aprobada para Paraguay) o, si sólo hay pagos de SIAFI, el objeto del gasto (tabla aprobada por la dueña el 07-10-2026). Sólo entran las relevantes: activas desde 2022, sin la marca «*MIPYME*», sin consorcios y con al menos L 5 millones adjudicados; primero las que venden a más entidades. Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí. Cada empresa llega con su RTN, su razón social y, si lo tiene, el dominio de su correo corporativo como web.',
    limitations: [
      'Sólo empresas que venden al Estado: las que no tienen contratos no aparecen.',
      'No hay tamaño oficial de lo grande: la relevancia (monto adjudicado) no es un número de trabajadores.',
      'La industria sale de lo que venden al Estado: imprenta, publicidad, protocolo, viajes y capacitación no se proponen.',
      'Sin correo corporativo, la empresa va a Descartadas y depende del rescate para encontrar su sitio.',
      'Snapshot estático — requiere recarga para sumar contratos nuevos.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos: sólo el dominio corporativo.',
    ],
  },
  {
    key: 'hn_public_entities',
    name: 'Entidades públicas compradoras de Honduras (ONCAE) — capa gratuita de Gobierno',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-HN-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña): 118 entidades con web propia (23 secretarías, 51 organismos nacionales, 11 alcaldías, 4 universidades u hospitales y 29 programas, comisiones y mancomunidades; 6 con RTN porque también venden al Estado) de 723 compradoras (592 sin web que las nombre, 13 ONG, fundaciones o sociedades fuera). Carga: scripts/source-catalog/run-hn-sources-etl.ts --apply --only=public.',
    countryCodes: ['HN'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://oncae.gob.hn/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita de Gobierno de Honduras: las entidades que compran en HonduCompras (secretarías de Estado, organismos y empresas públicas, universidades, hospitales y alcaldías), con la web que publica ONCAE o el dominio de su correo institucional. La web sólo se acepta si su dirección nombra a la entidad (su sigla, sus iniciales o una palabra distintiva de su nombre). Aprobado por la dueña el 07-10-2026: sólo las que tienen web.',
    limitations: [
      'Sin RTN: ONCAE publica a las entidades con un código propio; sólo llevan RTN las que también venden al Estado (Hondutel, UNAH…).',
      'La mayoría de alcaldías no publica web en HonduCompras (sólo correos gratuitos): quedan fuera.',
      'Sin tamaño ni presupuesto por entidad.',
    ],
    riskNotes: [
      'Sin RTN, «una empresa, un vendedor» se apoya en la web de la entidad.',
      'Del correo de contacto sólo se usa el dominio institucional, nunca la dirección.',
    ],
  },

  // ── Argentina ───────────────────────────────────────────────────────────────
  {
    key: 'ar_rns',
    name: 'RNS × COMPR.AR — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '6.350 sociedades del Registro Nacional de Sociedades que además son proveedoras del Estado (COMPR.AR) cargadas; 1.657 con sitio web desde el correo del SIPRO histórico (carga 06-10, autorizada). Comprobado en Producción el 06-10: Argentina × Tecnología (lote 0ab8ab54) y × Propiedad & Construcción (lote 063ea384) cumplieron la meta sólo con la capa gratuita, sin Apollo ni Tavily, con empresas con web y CUIT y sin repetir corridas anteriores. Recarga: run-ar-rns-snapshot-etl.ts con --sipro-legacy para conservar los dominios.',
    countryCodes: ['AR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://datos.jus.gob.ar/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita argentina por industria: 6.350 sociedades del Registro Nacional de Sociedades cruzadas con los proveedores del Estado de COMPR.AR, ordenadas por importe adjudicado. Antes de pagar a Apollo o Lusha, el Agente 1 propone empresas de esta carga según la tabla actividad → industria aprobada por la dueña (v2: mayoristas de informática en Tecnología y de equipo médico en Salud), intercaladas una a una con los empleadores ATP (`ar_atp_employers`).',
    limitations: [
      'Sólo sociedades que además son proveedoras del Estado (COMPR.AR): no representa todo el mercado argentino.',
      'El RNS no publica tamaño: más allá de las primeras 50-100 por industria (por importe adjudicado) puede proponer empresas chicas.',
      'No se recicla: una CUIT que ya es candidata en SellUp, cuyo descarte quedó cerrado (otra industria, otro tamaño, duplicada) o que fue descartada y sigue sin web no se vuelve a proponer; se lee el triple para llenar el tope con empresas nuevas.',
      'El RNS no publica sitio web: el dominio sale del correo que la sociedad declaró en el SIPRO histórico (anterior a 2016), sólo si se parece a su razón social de entonces y a la de hoy (1.657 de 6.350 en la prueba en seco del 06-10). Sin dominio, la empresa va a Descartadas y el buscador de sitio de Claude intenta rescatarla.',
      'La industria sale de la tabla aprobada por la dueña: actividades fuera de la tabla no se proponen.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
    ],
  },
  {
    key: 'ar_atp_employers',
    name: 'Empleadores ATP 2020 × RNS — capa gratuita por industria con tamaño',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '2.851 sociedades activas con 100 o más trabajadores en ATP 2020 cargadas (06-10, autorizada; verificada por lectura: Swiss Medical, Hospital Italiano, Galeno, Farmacity, Falabella); 348 con sitio web desde el SIPRO histórico. El Agente 1 las propone intercaladas con las proveedoras del Estado. Las que no tienen web van a Descartadas y el rescate con Claude busca su sitio; al pasar a revisión conservan su CUIT. Recarga: run-ar-atp-employers-etl.ts con --sipro-legacy.',
    countryCodes: ['AR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://datos.gob.ar/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita argentina por industria con señal de tamaño: sociedades que en 2020 declararon 100 o más trabajadores en el programa ATP (datos.gob.ar, CC-BY 4.0), con razón social y actividad del Registro Nacional de Sociedades ya cargado. Es el único padrón público con CUIT y trabajadores por empresa. El Agente 1 las propone intercaladas con las proveedoras del Estado (`ar_rns`), de más a menos trabajadores, según la misma tabla actividad → industria.',
    limitations: [
      'Foto de 2020: empresas creadas después no aparecen.',
      'Los trabajadores son los que cobraron ATP en ese mes: un piso, no la plantilla total.',
      'Sólo sociedades todavía activas en el Registro Nacional de Sociedades y con actividad dentro de la tabla aprobada.',
      'Tecnología casi no aparece (59 empresas): para esa industria la capa gratuita sigue dependiendo de las proveedoras del Estado.',
      'ATP no publica sitio web: el dominio sale del correo del SIPRO histórico cuando la empresa fue proveedora del Estado (348 de 2.851 en la prueba en seco del 06-10); el resto va a Descartadas y depende del rescate con Claude.',
      'Snapshot estático — no se actualiza.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'Los trabajadores se usan sólo para ordenar y filtrar; no llegan al candidato como tamaño confirmado.',
    ],
  },
  {
    key: 'ar_rns_registry',
    name: 'Registro Nacional de Sociedades — CUIT por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '1.194.956 sociedades activas del Registro Nacional de Sociedades (datos.jus.gob.ar) cargadas. El Agente 1 completa el CUIT por nombre en cada corrida (Apollo, Tavily, Claude e importación). Cubre formas societarias compuestas, asociaciones civiles, variantes con/sin «Argentina» y palabras juntas.',
    countryCodes: ['AR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://datos.jus.gob.ar/',
    automationLevel: 'high',
    recommendedUse:
      'Carga del Registro Nacional de Sociedades (datos.jus.gob.ar) con 1.194.956 sociedades activas. En cada corrida del Agente 1 completa el CUIT por nombre de empresa. CUIT seguro sólo cuando exactamente un CUIT tiene ese mismo núcleo de nombre; los homónimos quedan como señal y los nombres genéricos nunca se buscan. Si el núcleo exacto no aparece, prueba en orden (siempre nombres exactos): con forma societaria compuesta («ARCOR» → «ARCOR S A I C», asociaciones civiles), con o sin «Argentina» al final y con las palabras juntas («MERCADO LIBRE» → «MERCADOLIBRE»). Medido 05-10 sobre 79 marcas argentinas: 38 con CUIT seguro (antes 30).',
    limitations: [
      'Sólo sociedades activas del registro: no incluye personas humanas con actividad comercial.',
      'No trae sector ni tamaño de la empresa.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
      'Las marcas con otra razón social (Coto, La Anónima, Edenor, Naranja X) y las cooperativas no se encuentran por nombre.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas.',
    ],
    riskNotes: [
      'Un nombre repetido o genérico no da un CUIT seguro; queda como señal.',
    ],
  },
  {
    key: 'ar_public_entities',
    name: 'Entidades públicas de Argentina — CUIT por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Activa: 337 entidades cargadas el 07-10 (autorizada; verificada por lectura: 222 municipios, 55 organismos nacionales y 60 universidades nacionales). Si el Registro Nacional de Sociedades no da un CUIT seguro, el Agente 1 busca el nombre de la candidata en este directorio. Recarga: run-ar-public-entities-etl.ts.',
    countryCodes: ['AR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.argentina.gob.ar/interior/observatorio-politico-electoral/refeglo',
    automationLevel: 'high',
    recommendedUse:
      'Directorio de entidades públicas de Argentina armado cruzando fuentes oficiales gratuitas (scripts/source-catalog/extract-ar-public-entities.py): el Registro Federal de Gobiernos Locales (ReFeGLo: municipios, web y población del Censo 2022), el padrón de ARCA (CUIT por nombre), el SIPRO (organismos públicos con CUIT), la dotación del INDEC por organismo, el Mapa del Estado (web de cada organismo) y Wikidata (web de universidades). Ni el Registro Nacional de Sociedades ni ATP traen municipios u organismos: sin este directorio, una alcaldía o un ministerio argentino nunca tenía CUIT. «Municipio de», «Municipalidad de» y «Municipalidad del Partido de» se tratan como el mismo nombre; la sigla entre paréntesis se ignora.',
    limitations: [
      'Sólo municipios de 20.000 habitantes o más, organismos nacionales de 200 empleados o más (dotación INDEC) y universidades nacionales.',
      'El CUIT de un municipio sale del padrón de ARCA por nombre: sólo coincidencias únicas o confirmadas por la provincia del SIPRO (32 municipios ambiguos y 38 sin coincidencia quedaron fuera).',
      'Sin provincias ni organismos provinciales: no hay una fuente oficial gratuita que los liste con CUIT.',
      'Un nombre de una sola palabra queda como pista, nunca como CUIT seguro.',
      'Snapshot estático — se rearma desde las descargas públicas cuando se recargue.',
    ],
    riskNotes: [
      'Un dominio compartido (argentina.gob.ar, redes sociales) nunca se guarda como web de una entidad.',
      'No se guardan personas, autoridades, correos ni teléfonos: sólo CUIT, nombre, web y tamaño.',
    ],
  },
  {
    key: 'ar_public_entities_discovery',
    name: 'Entidades públicas de Argentina — capa gratuita de Gobierno',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Activa: 337 entidades cargadas el 07-10 (autorizada; 298 con web). Corrida AR×Gobierno de0ae1f2: 10 de 10 con CUIT y web, sin gastar créditos. Desde SOURCES-AR-PUBLIC-ENTITY-SIZE-1 la dotación del INDEC de cada organismo nacional llega a la ficha como tamaño oficial.',
    countryCodes: ['AR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.argentina.gob.ar/interior/observatorio-politico-electoral/refeglo',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita argentina para la industria Gobierno (aprobada por la dueña el 07-10-2026): antes de pagar a Apollo o Lusha, el Agente 1 propone sólo entidades de este directorio —municipios de 20.000 habitantes o más (por población), organismos nacionales de 200 empleados o más (por dotación) y universidades nacionales—, cada una con su CUIT y su web oficial. Las sociedades del Registro Nacional de Sociedades y de ATP ya no se ofrecen en Gobierno: eran 7 empresas del Estado, ninguna con web.',
    limitations: [
      'Sin provincias ni organismos provinciales.',
      'Sólo los organismos nacionales llevan tamaño a la ficha (dotación INDEC, agosto de 2026); municipios y universidades quedan sin tamaño: la población no son trabajadores.',
      'Las entidades sin web (39 de 337) van a Descartadas como cualquier otra de la capa gratuita y dependen del rescate con Claude.',
      'Nunca repite lo que SellUp ya tiene (candidatas o descartes por CUIT).',
    ],
    riskNotes: [
      'Las entidades que propone pasan a revisión humana; no se crean cuentas automáticamente.',
    ],
  },

  // ── Bolivia ─────────────────────────────────────────────────────────────────
  {
    key: 'bo_seprec_live',
    name: 'SEPREC — Registro de Comercio de Bolivia (NIT por nombre, en vivo)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'backend_connected',
    nextAction:
      'Consulta en vivo y gratuita en cada corrida, DESPUÉS de la lista de grandes contribuyentes: el Agente 1 busca la empresa por nombre en el SEPREC y lee su NIT. Peticiones en fila, espaciadas 4 s (el SEPREC frena las ráfagas; medido el 06-10) y como mucho 45 s por corrida: unas 5-8 empresas. Los nombres de entidades públicas no se consultan.',
    countryCodes: ['BO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://miempresa.seprec.gob.bo/',
    automationLevel: 'medium',
    recommendedUse:
      'Bolivia no publica un padrón descargable de empresas. En cada corrida del Agente 1 se consulta en vivo la búsqueda por nombre del Servicio Plurinacional de Registro de Comercio (SEPREC) y, para las empresas activas cuyo nombre coincide exactamente, su ficha básica para leer el NIT (nunca los contactos). Probado el 02-10: Cervecería Boliviana Nacional y Banco Mercantil Santa Cruz devuelven su NIT. NIT seguro sólo cuando exactamente un NIT tiene ese mismo núcleo de nombre (la forma societaria se quita por su estructura, también en medio: «DAPIBOL S.A. AGENCIA DESPACHANTE…» = DAPIBOL; y la web o el país pegados: «Cognos.com.bo» = COGNOS). Una marca de una sola palabra o una marca dentro de UNA sola razón social sólo es NIT seguro si la web propia de la empresa es esa marca (datec.com.bo = DATEC LTDA.; alpasur.com.bo = ALMACENES PACIFICO SUR S.A. ALPASUR; dueña, 06-10); si no, queda como pista.',
    limitations: [
      'Es la búsqueda que usa el portal público del SEPREC, no un servicio documentado para terceros: puede cambiar sin aviso.',
      'Lenta y con límite de ritmo: sostenido, el SEPREC deja pasar ~1 petición cada 5 s (06-10). Peticiones en fila cada 4 s; ante un 429 se espera 5 s y se reintenta una vez. Con 45 s por corrida alcanza para unas 5-8 empresas; tras 3 fallos seguidos se apaga en esa corrida.',
      'Excluye empresas unipersonales (personas), matrículas no activas y entidades públicas (no se registran en el SEPREC).',
      'Si la marca aparece dentro de la razón social de UNA sola sociedad activa (búsqueda con 5 resultados o menos) y la web no la confirma, su NIT queda como PISTA para revisar, nunca en el campo fiscal.',
      'Aseguradoras con nombre corto («Alianza Seguros») que el SEPREC escribe largo (COMPAÑIA DE SEGUROS): si el nombre corto da 0 resultados se hace UNA búsqueda más con la forma larga, y lo que salga queda como PISTA. «SAFI» y «SOCIEDAD ADMINISTRADORA DE FONDOS DE INVERSION» se quitan como forma societaria.',
      'Sin NIT para las empresas con la matrícula NO renovada: el SEPREC no muestra su ficha (Solucredit S.R.L., Intersoft S.A.). Si es gran contribuyente, el NIT sale de la lista cargada.',
    ],
    riskNotes: [
      'Si el SEPREC cambia o cae, las empresas bolivianas que no son grandes contribuyentes simplemente quedan sin NIT; la corrida sigue.',
      'Uso autorizado por la dueña el 02-10 sabiendo que no es un servicio público documentado.',
    ],
  },
  {
    key: 'bo_large_taxpayers',
    name: 'Grandes contribuyentes de Bolivia — NIT por nombre (Impuestos Nacionales + Aduana + SEPREC)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Cargada y verificada (07-10): 2.298 sociedades con NIT (95 PRICO) + 356 siglas oficiales (bo_name_alias); la consulta al SEPREC sigue para completar ~4.300. Corrida BO×Tecnología 6a7af4ea: NIT oficial en las 10 empresas que propuso la capa gratuita. Simulación con las 32 empresas bolivianas reales de Prod: 0 → 10 NIT seguros. NIT por nombre en TODAS las corridas (Apollo, Tavily, Claude y buscador gratuito), antes que el SEPREC en vivo, y categoría PRICO/GRACO al filtro de tamaño (sólo informa: no aprueba ni descarta). Recarga (anual, con autorización): reconstruir la lista con las resoluciones de categorización de Impuestos Nacionales (www.impuestos.gob.bo, RND «Categorización, recategorización y confirmación de contribuyentes PRICO, GRACO y RESTO») y las listas PRIO y OEA de la Aduana (www.aduana.gob.bo), consultar cada NIT en el SEPREC con scripts/source-catalog/run-bo-seprec-nit-crawl.ts (lento: ~1 NIT cada 10 s) y cargar con scripts/source-catalog/run-bo-large-taxpayers-etl.ts --apply.',
    countryCodes: ['BO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.impuestos.gob.bo/',
    automationLevel: 'medium',
    recommendedUse:
      'Lista oficial de las sociedades más grandes de Bolivia: Impuestos Nacionales publica en sus resoluciones los NIT de los principales (PRICO) y grandes (GRACO) contribuyentes; la lista vigente se reconstruye desde la recategorización completa de 2018 con las altas y bajas de 2022, 2023 y 2024 (vigente desde el 01-01-2025). Se suman los Principales Operadores de Comercio Exterior (PRIO) y los Operadores Económicos Autorizados (OEA) de la Aduana. El nombre, el departamento y el objeto social de cada NIT salen del SEPREC (matrícula = NIT). NIT seguro por nombre con la misma regla que el SEPREC en vivo.',
    limitations: [
      'Sólo grandes contribuyentes (~5.000 sociedades de ~400.000 unidades del SEPREC): las medianas y pequeñas siguen dependiendo del SEPREC en vivo.',
      'Las resoluciones sólo publican cambios de categoría: la lista se reconstruye y puede quedar desfasada hasta la próxima resolución.',
      'PRICO/GRACO se eligen por impuestos y ventas, no por trabajadores: no es un tamaño en personas.',
      'Cooperativas, entidades públicas y sociedades sin matrícula de comercio no tienen nombre en el SEPREC y no entran.',
      'Siglas oficiales por NIT (bo_name_alias, misma carga): las de la razón social (TELECEL, DMC, DISMATEC) y la de gob.bo para empresas públicas (ENTEL). Las usa el rescate para encontrar la web, como los nombres oficiales de Ecuador (corrida 07-10: con la razón social larga no encontraba entel.bo).',
    ],
    riskNotes: [
      'No se guardan contactos ni personas: sólo NIT, razón social, departamento, tipo societario y objeto social.',
    ],
  },
  {
    key: 'bo_large_taxpayers_discovery',
    name: 'Grandes contribuyentes de Bolivia — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Verificada en corrida real (07-10, BO×Tecnología 6a7af4ea): la capa propuso 10 grandes contribuyentes con NIT, todas sin web; el rescate (antes del banco y de Tavily) halló la web de 4 y 1 llegó a revisión (Digitalwork, NIT 1003403029); 0 repetidas entre lotes. Capa gratuita de Bolivia: antes de pagar a proveedores, el Agente 1 propone grandes contribuyentes (PRICO primero) de la industria pedida, con NIT.',
    countryCodes: ['BO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.impuestos.gob.bo/',
    automationLevel: 'high',
    recommendedUse:
      'Sociedades activas, no unipersonales y con la matrícula de comercio RENOVADA de la lista de grandes contribuyentes. La industria sale de la tabla de palabras sobre la razón social y el objeto social (bo-keyword-ciiu4-macro-v1, traducida a la tabla aprobada de Argentina por división CIIU). Cada empresa llega con su NIT y su razón social.',
    limitations: [
      'La industria sale del texto de la escritura, no de un código: puede fallar en objetos sociales genéricos («actos de comercio en general»), que no se proponen.',
      'Ni Impuestos ni el SEPREC publican la web: las empresas llegan sin ella y dependen del rescate.',
      'Hoteles, restaurantes, medios y educación no se proponen (igual que Argentina).',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
    ],
  },
  {
    key: 'bo_public_entities_discovery',
    name: 'Entidades públicas de Bolivia (gob.bo) — capa gratuita de Gobierno',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Cargada y verificada (07-10): 653 entidades de gob.bo (208 con web), 280 ofrecidas (Gobierno, empresas públicas nacionales en su industria, cajas de salud). Capa gratuita de Gobierno (y de empresas públicas nacionales y cajas de salud en su industria) con la web oficial de gob.bo. Recarga (con autorización): bajar las fichas del sitemap de www.gob.bo (despacio, ~2,5 s por ficha) y cargar con scripts/source-catalog/run-bo-public-entities-etl.ts --apply.',
    countryCodes: ['BO'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.gob.bo/entidades',
    automationLevel: 'high',
    recommendedUse:
      'Portal único del Estado (AGETIC, DS 5340/2025): ficha de cada entidad con su web oficial, su entidad madre y su ubicación. Se proponen gobernaciones, ministerios, organismos nacionales y las alcaldías de las nueve capitales y El Alto; las empresas públicas nacionales (ENDE, BoA, Entel…) en su industria y las cajas de salud en Salud. Primero las que traen web.',
    limitations: [
      'Sin NIT: ninguna fuente oficial gratuita lo publica para las entidades públicas.',
      'gob.bo casi no trae web de alcaldías ni gobernaciones: llegan sin ella y dependen del rescate.',
      'Sin tamaño: por eso sólo se proponen las alcaldías de las capitales y El Alto; las demás quedan fuera (el SICOES, que publica la categoría por habitantes, bloquea el acceso).',
    ],
    riskNotes: [
      'Del correo de contacto sólo se usa el dominio institucional, nunca la dirección.',
    ],
  },

  // ── Brasil ──────────────────────────────────────────────────────────────────
  {
    key: 'br_receita_dados_abertos',
    name: 'Receita Federal CNPJ Dados Abertos (Bulk)',
    // ── Estado operativo real — BR-PRODUCTION-RELEASE ────────────────────────
    //
    // Historia: BR-SOURCE-8B-UI-STANDARDIZE clasificó esta fuente como
    // `discovery` + `pending_integration_design` + `not_connected` cuando lo único
    // listo era la preparación LOCAL (GO Legal/Privacy BR-LEGAL-2, parser de
    // muestra BR-SOURCE-2, validador de manifiesto BR-SOURCE-6, dry-run local
    // BR-SOURCE-7) y no existía diseño de integración.
    //
    // Qué cambió: los cortes funcionales A→E1 construyeron la integración
    // completa — snapshot mensual con identidad y `snapshot_run_id` (CUT A,
    // migración 127), ejecutor + gateway SQL + adapter BR consumidos por Agent 1
    // (CUT B), periodo congelado y publicación fijada (CUT B1/B2), resolución de
    // la candidata al establecimiento por nombre canónico exacto dentro de la
    // publicación fijada (CUT C), promoción VALLADA de la identidad fiscal
    // resuelta (CUT D, migración 133) y sanitización a nivel de fila (CUT E1).
    // Por eso los tres valores anteriores dejaron de ser ciertos:
    //
    //   · `discovery` era incorrecto: Brasil NO descubre empresas. Receita entra
    //     DESPUÉS del descubrimiento, a enriquecer e identificar fiscalmente a una
    //     candidata que ya existe → `enrichment`.
    //   · `pending_integration_design` era incorrecto: el diseño de integración ya
    //     no está pendiente, está construido y verde en local. Lo que sigue
    //     pendiente son los DATOS: la migración 133 no está aplicada en Producción
    //     y el snapshot nacional de Receita no está cargado → `partial_pending_data`.
    //   · `not_connected` describía mal el CONTRATO de acceso: no hay API live ni
    //     credenciales; se lee un snapshot mensual publicado, offline y de sólo
    //     lectura → `read_only_snapshot`.
    //
    // Qué NO cambia, deliberadamente:
    //
    //   · `operationalStatus` sigue en `validation_only` ("Solo validación").
    //     Mientras la 133 no esté aplicada y el snapshot nacional no esté cargado,
    //     esta fuente produce CERO salida automática en Producción, y el estado
    //     operativo no debe afirmar operatividad que el producto todavía no tiene.
    //     La operación de Producción que aplique la 133 y cargue el snapshot es la
    //     que puede llevarlo a `operational_verified` + `connected_post_approval`,
    //     igual que `pe_sunat_bulk`. NO antes.
    //   · `read_only_snapshot` mantiene la acción en "Ver detalle" —nunca
    //     "Conectar"— por el `default` de action-presentation.ts, y mantiene la
    //     ficha de detalle SIN paneles genéricos de conexión, porque
    //     shouldSkipGenericConnectionPanels ya cubre ese connection mode.
    //     Presentacional: ningún valor de aquí habilita import, runtime, Agent 1
    //     live ni HubSpot.
    sellupUse: 'enrichment',
    aiFlowStatus: 'partial_pending_data',
    connectionMode: 'read_only_snapshot',
    // Reconciliación de clave (BR-SOURCE-8-UI-FIX1): la UI/registry conserva la
    // clave existente `br_receita_dados_abertos` para no duplicar la fuente de
    // Brasil. Los contratos técnicos (parser, staging, dry-run) usan la clave
    // canónica `br_receita_cnpj_dados_abertos`. No se renombra `key` porque ya
    // está en uso por la UI y las rutas del catálogo.
    canonicalTechnicalSourceKey: 'br_receita_cnpj_dados_abertos',
    sourceKeyReconciliation: {
      registrySourceKey: 'br_receita_dados_abertos',
      canonicalTechnicalSourceKey: 'br_receita_cnpj_dados_abertos',
      reason:
        'La clave existente del catálogo/UI se conserva para evitar duplicar la fuente de Brasil; los contratos técnicos de parser, staging y dry-run usan la clave canónica br_receita_cnpj_dados_abertos.',
    },
    nextAction:
      'CONGELADA (13-10-2026): Brasil ya funciona con la capa liviana de Receita (br_receita_registry y br_receita_directory, cargadas y verificadas), que la reemplaza; esta carga nacional pesada no se va a hacer salvo decisión nueva de la dueña. Integración construida y verde en local (snapshot mensual, publicación fijada, resolución por nombre, promoción vallada de identidad fiscal). Lo que haría falta para encenderla en Producción: aplicar la migración 133 y cargar el snapshot nacional de Receita. Import, runtime, HubSpot y generación live permanecen bloqueados hasta esa operación de Producción con aprobación explícita.',
    countryCodes: ['BR'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'validation_only',
    type: 'official_registry',
    url: 'https://dadosabertos.rfb.gov.br/CNPJ/',
    automationLevel: 'high',
    recommendedUse: 'Registro empresarial oficial de Brasil, usado para ENRIQUECER después del descubrimiento: nunca descubre empresas. Dataset más completo de LATAM — ~60M CNPJs (~22M activos). Archivos ZIP: CNPJ, razão social, CNAE, município, situação cadastral, capital social, porte. Lectura de snapshot mensual publicado (offline, sólo lectura, sin credenciales). La ingesta nacional permanece BLOQUEADA hasta una operación de Producción con aprobación explícita.',
    limitations: [
      'Descarga ~4.7 GB comprimido / ~17 GB descomprimido — procesamiento batch offline obligatorio',
      'Acceso desde fuera de Brasil puede dar timeout; usar mirror: dados.gov.br o arquivos.receitafederal.gov.br',
      'No incluye datos de contacto (teléfono/email) en la mayoría de registros',
      'Licencia CC BY-ND 3.0 — no permite derivados; verificar uso comercial con legal antes de producción',
    ],
    riskNotes: [
      'Import, runtime enrichment, Agent 1 live y sincronización HubSpot BLOQUEADOS hasta hito separado con aprobación explícita',
      'Filtrar por situação cadastral: Ativa',
      'Verificar disponibilidad de mirror antes de procesar en producción',
    ],
  },
  {
    key: 'br_receita_cnpj',
    name: 'Receita Federal CNPJ (Referencia institucional)',
    // Clasificación (BR-SOURCE-8B-UI-STANDARDIZE): referencia institucional
    // complementaria, NO una segunda fuente operativa de Brasil. Se clasifica
    // explícitamente (mismo patrón que ec_sercop) para que salga del tab
    // "Operativas IA", no muestre CTA "Conectar" y abra el detalle de solo
    // lectura. La ingesta bulk la cubre br_receita_dados_abertos.
    sellupUse: 'manual_reference',
    aiFlowStatus: 'pending_integration_design',
    connectionMode: 'not_connected',
    nextAction:
      'Referencia institucional para validación puntual de CNPJ. No conectada y sin diseño de integración — la ingesta bulk la cubre br_receita_dados_abertos. Sin importación ni runtime.',
    countryCodes: ['BR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'validation_only',
    type: 'official_registry',
    url: 'https://www.gov.br/receitafederal/',
    automationLevel: 'low',
    recommendedUse: 'Referencia institucional y validación puntual de CNPJ. No duplicar ingesta bulk si br_receita_dados_abertos está activa — esta fuente es complementaria para consultas individuales o verificación de registros específicos.',
    limitations: ['Sin descarga masiva directa desde el portal web', 'Datos de contacto mínimos en la fuente oficial'],
    riskNotes: ['No usar como pipeline de discovery masivo; usar br_receita_dados_abertos para ingesta bulk'],
  },
  {
    key: 'br_cnpj_ws',
    name: 'cnpj.ws (API tercero)',
    // Clasificación (BR-SOURCE-8B-UI-STANDARDIZE): candidato / API de tercero no
    // oficial, NO fuente activa. Se clasifica como requiere-validación (mismo
    // patrón que ec_ekos) para que salga del tab "Operativas IA", no muestre CTA
    // "Conectar" y abra el detalle de solo lectura. Requiere validación de TOS,
    // SLA y legalidad antes de considerar cualquier diseño de integración.
    sellupUse: 'pending_classification',
    aiFlowStatus: 'requires_validation',
    connectionMode: 'not_connected',
    nextAction:
      'Descartada (14-10-2026): tercero no oficial sobre datos de Receita Federal, con términos, SLA y legalidad sin validar; Brasil ya tiene la capa oficial de Receita cargada (CNPJ por nombre y por web). No se conecta.',
    countryCodes: ['BR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'discarded_paid_or_tos',
    type: 'commercial_provider',
    url: 'https://www.cnpj.ws/',
    automationLevel: 'high',
    recommendedUse: 'API REST sobre datos CNPJ. Más conveniente que Receita Federal directa para integraciones.',
    limitations: ['Tercero no oficial sobre datos de Receita Federal'],
    riskNotes: ['Validar TOS y SLA antes de usar en producción'],
  },
  // SOURCES-BR-LIGHT-1 — opción A (subconjunto liviano) aprobada por la dueña el
  // 13-10-2026. NO reemplaza ni enciende br_receita_dados_abertos (la carga nacional
  // pesada sigue congelada): son claves de fuente distintas en source_company_snapshots.
  {
    key: 'br_receita_registry',
    name: 'Receita Federal — CNPJ por nombre (matrices activas DEMAIS y entes públicos)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-BR-LIGHT-1: CARGADO y verificado en Prod el 13-10-2026 (autorizado por la dueña): 1.399.168 filas (cadastro CNPJ de 2026-09: sociedades privadas DEMAIS y entes públicos, matriz activa; 271.914 con web), con sus alias (br_receita_name_alias: nome fantasia, nombre comercial de la CVM, partes de la razón social, clave pública de municipios y estados) y su web cuando encaja con el nombre (br_receita_domain_key). Carga: bajar Empresas0..9, Estabelecimentos0..9, Cnaes y Municipios de arquivos.receitafederal.gov.br (Dados/Cadastros/CNPJ/<AAAA-MM>), correr scripts/source-catalog/extract-br-receita-light.py y luego scripts/source-catalog/run-br-receita-light-etl.ts --subset=… --cvm=… --apply (con SELLUP_ALLOW_LARGE_SOURCE_IMPORT=true y SELLUP_CONFIRMED_SOURCE_KEY=br_receita_registry; repetir con br_receita_name_alias y br_receita_domain_key).',
    countryCodes: ['BR'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://arquivos.receitafederal.gov.br/',
    automationLevel: 'high',
    recommendedUse:
      'Cadastro CNPJ de la Receita Federal (datos abiertos), sólo la parte que el Agente 1 usa: la matriz activa de las sociedades privadas con porte DEMAIS (ni ME ni EPP) y de los entes públicos. En cada corrida completa el CNPJ por nombre para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). Prueba el nombre (sin LTDA, S.A., S/A, EIRELI, ME, EPP, «& Cia», «em recuperação judicial»…), sin «Grupo» y sin «Brasil», contra la razón social, el nome fantasia y el nombre comercial de la CVM; si la candidata trae web, la usa para elegir dentro de un grupo («ambev.com.br» → AMBEV S.A.) y, si el nombre no alcanza, busca por la web entre las empresas grandes cuyo nombre contiene el de la candidata («petrobras.com.br» → PETROLEO BRASILEIRO S A PETROBRAS). El porte llega al filtro de tamaño: ME y EPP se descartan; DEMAIS no decide.',
    limitations: [
      'Sólo matrices activas DEMAIS y entes públicos: una ME o una EPP no se encuentra, así que no se descarta por esta vía.',
      'DEMAIS significa «ni ME ni EPP» por facturación: no prueba 200 o más empleados.',
      'Las marcas que no son ni razón social ni nome fantasia (Vivo, Nubank, Americanas…) sólo se encuentran por su web.',
      'Medido con 100 grandes brasileñas: ~60 con CNPJ, de las cuales ~10 caen en otra empresa del mismo grupo; por eso dos empresas del grupo con la misma web nunca dan un CNPJ seguro.',
      'Snapshot estático — la Receita publica cada mes; requiere recarga.',
    ],
    riskNotes: [
      'Del correo del cadastro sólo se guarda el dominio y sólo si encaja con el nombre (512 mil correos son de la contadora o del grupo); nunca correos, teléfonos, socios ni direcciones.',
      'Fondos, condominios, SPE y consorcios no aportan alias (no son la empresa que nombran).',
    ],
  },
  {
    key: 'br_receita_directory',
    name: 'Receita Federal — capa gratuita por industria (DEMAIS con capital ≥ R$ 1 M o 3+ sucursales)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-BR-LIGHT-1 (tabla CNAE → industria aprobada por la dueña el 13-10-2026): CARGADO y verificado en Prod el 13-10-2026 y RECARGADO tras #667 (autorizado): 120.427 filas (sociedades privadas sin holdings, fondos ni SPE inmobiliarias, con web que encaja con el nombre cuando existe, más las cabezas de entes públicos con web .gov.br); alias 470.646 y claves de web 246.918. BR×Tecnología y BR×Gobierno: 10/10 gratis con CNPJ y web, US$0. Se carga con el mismo script que br_receita_registry (SELLUP_CONFIRMED_SOURCE_KEY=br_receita_directory).',
    countryCodes: ['BR'],
    sectors: [],
    priority: 'P0',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://arquivos.receitafederal.gov.br/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita brasileña por industria: matrices activas de sociedades privadas DEMAIS con capital social de R$ 1 M o más o con 3 o más sucursales activas (el corte que da más empresas gratis), clasificadas por su CNAE principal con la misma tabla por división que Argentina, Perú y Ecuador (farmacias y mayoristas de medicamentos → Salud; informática al por mayor y al por menor → Tecnología). Se ofrecen de más a menos capital y sucursales. Gobierno y Salud suman las cabezas de entes públicos (municipios, estados, ministerios, universidades, hospitales) con su web .gov.br. Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí; cada empresa llega con su CNPJ y, cuando encaja con su nombre, su web.',
    limitations: [
      'El capital y las sucursales no son empleados: muchas empresas propuestas no llegan a 200 personas y las descarta el filtro de tamaño.',
      'Hoteles, restaurantes, medios, educación privada y asociaciones no se proponen (sin macro), igual que en Argentina.',
      'Sin web que encaje con el nombre, la empresa va a Descartadas y depende del rescate para encontrar su sitio.',
      'Snapshot estático — requiere recarga.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos: sólo el dominio corporativo.',
    ],
  },
  {
    key: 'br_cvm_cia_aberta',
    name: 'CVM — cadastro de companhias abertas (nombre comercial y web de las cotizadas)',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-BR-LIGHT-1: 756 compañías activas (723 con correo de relación con inversores). No tiene carga propia: se cruza por CNPJ al cargar br_receita_registry (--cvm=cad_cia_aberta.csv de dados.cvm.gov.br/dados/CIA_ABERTA/CAD/DADOS/).',
    countryCodes: ['BR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://dados.cvm.gov.br/dataset/cia_aberta-cad',
    automationLevel: 'high',
    recommendedUse:
      'Cadastro abierto de la CVM con las empresas que cotizan en bolsa. Aporta su nombre comercial como alias («TELEFÔNICA BRASIL», «CELESC») y el dominio de su correo de relación con inversores como web, y marca a la cotizada para elegir dentro de un grupo cuando varias empresas comparten la misma web («bradesco.com.br» → BANCO BRADESCO S.A.).',
    limitations: ['Sólo las ~760 empresas activas con acciones o deuda registrada en la CVM.'],
    riskNotes: ['Del correo sólo se guarda el dominio.'],
  },

  // ── Costa Rica ──────────────────────────────────────────────────────────────
  {
    key: 'cr_company_registry',
    name: 'Registro de cédulas de Costa Rica (MEIC, SICOP, Zona Franca, SUGEF, entidades públicas) — cédula jurídica por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Verificado en Prod: 19.911 cédulas (con la lista de Grandes Contribuyentes, SOURCES-CR-LARGE-TAXPAYERS-1) y 1.107 alias en cr_company_name_alias (530 por web oficial, incluidos los 363 de los socios de CICR cargados el 08-10-2026). Composición: + empresas en Zona Franca de PROCOMER, entidades supervisadas por SUGEF y 385 instituciones públicas de SICOP con cédula 2…/4…/3-014/3-007), el núcleo nuevo (forma societaria reconocida por su estructura), sus alias (cr_company_name_alias: nombre anterior, siglas oficiales de MIDEPLAN, clave de municipalidad) y el tramo PYME del MEIC. Recarga: scripts/source-catalog/run-cr-company-registry-etl.ts --pymes=… --recursos=… --aclaraciones=… --zona-franca=… --sugef=… --sicop-institutions=… --mideplan=<salida de scripts/source-catalog/extract-cr-mideplan-fichas.py> --apply=registry,alias.',
    countryCodes: ['CR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://datos.go.cr/',
    automationLevel: 'high',
    recommendedUse:
      'Costa Rica no publica un padrón abierto de personas jurídicas (el Registro Nacional pide usuario y captcha; la consulta de Hacienda bloquea por geografía). Se combinan fuentes oficiales y gratuitas: la lista de PYMES activas del MEIC, los archivos de recursos y aclaraciones de SICOP (Hacienda, datos.go.cr, CC-BY), el Excel de empresas en Régimen de Zona Franca de PROCOMER, la lista de entidades supervisadas por SUGEF, la lista de Grandes Contribuyentes Nacionales de Hacienda (947, noviembre de 2025) y las instituciones compradoras de SICOP (ministerios, poderes, autónomas, bancos del Estado, universidades públicas y las 84 municipalidades). En cada corrida del Agente 1 completa la cédula jurídica por nombre, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). Se prueban variantes del nombre en orden (forma societaria escrita de cualquier manera, con o sin «de Costa Rica», nombre anterior, sigla oficial, clave que iguala «Municipalidad de San José» con «MUNICIPALIDAD DEL CANTÓN CENTRAL DE SAN JOSÉ»). Si la web de la candidata es la web oficial de una entidad pública (ficha de MIDEPLAN), esa cédula manda aunque el nombre sea una sigla («TEC» con tec.ac.cr). Cédula segura sólo cuando exactamente una cédula tiene esa clave; un nombre de una sola palabra o una sigla necesita que la web lo confirme. Si la sociedad está en la lista del MEIC, su tramo (micro hasta 10, pequeña hasta 35, mediana hasta 100) llega al filtro de tamaño: micro y pequeña se descartan, mediana no decide.',
    limitations: [
      'La lista de Grandes Contribuyentes es de noviembre de 2025 y su descarga está bloqueada fuera de Costa Rica: la aporta la dueña (copia del Internet Archive).',
      'Las marcas que no son la razón social (Gollo, EPA, Kölbi, Pequeño Mundo…) no se encuentran.',
      'Los hospitales de la CCSS no tienen cédula propia (compran con la de la CCSS) y no se asignan.',
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas (MEIC de enero de 2025, Zona Franca de agosto de 2025).',
    ],
    riskNotes: [
      'La cédula jurídica no tiene dígito verificador documentado: sólo se valida la forma (10 dígitos que empiezan por 2, 3 o 4).',
      'Nunca cédulas físicas ni DIMEX. Un alias nunca puede ser el nombre propio de otra cédula; fideicomisos, consorcios y asociaciones solidaristas no aportan alias.',
      'El snapshot cr_sicop anterior se cargó sin nombres y no sirve para buscar por nombre; ésta es la fuente que se usa.',
    ],
  },
  {
    key: 'cr_free_directory',
    name: 'Directorio oficial de Costa Rica (SICOP, Zona Franca, entidades públicas) — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-CR-CLOSE-1 (reutiliza las tablas aprobadas UNSPSC de Paraguay y CIIU de Argentina/Perú; aprobado por la dueña el 06-10-2026): Verificado en Prod: 2.364 filas (SICOP con nombre, Zona Franca, entidades públicas, Grandes Contribuyentes y 61 socios de CICR; 371 con web; fuera las micro o pequeñas según el MEIC). 1.ª corrida CR×Gobierno 07-10: 10/10 con cédula y web. 1.ª corrida CR×Tecnología 07-10: 20 propuestas con cédula, sin web ⇒ Descartadas y rescate. Recarga: bajar las ofertas anuales y las solicitudes de SICOP de datos.go.cr, correr scripts/source-catalog/extract-cr-sicop-suppliers.py y luego run-cr-company-registry-etl.ts … --sicop-suppliers=… --apply=directory.',
    countryCodes: ['CR'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://datos.go.cr/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita costarricense por industria, antes de pagar a Apollo o Lusha. Tres fuentes oficiales y gratuitas, una fila por cédula: (1) sociedades que ofertaron al Estado en SICOP 2022-2024 (Hacienda, datos.go.cr, CC-BY), clasificadas por lo que venden (UNSPSC, tabla aprobada de Paraguay) y ordenadas por a cuántas instituciones ofertan; (2) empresas en Régimen de Zona Franca (PROCOMER), clasificadas por su actividad CAECR (CIIU Rev. 4, tabla aprobada) y ofrecidas primero; (3) entidades públicas para Gobierno, con su web de la ficha de MIDEPLAN. Cada empresa llega con su cédula jurídica y su razón social.',
    limitations: [
      'Sin las que el MEIC registra como micro o pequeña (decisión de la dueña, 06-10-2026); las medianas entran y el filtro de tamaño no las decide solo.',
      'Las proveedoras de SICOP sólo entran si el registro tiene su nombre (las ofertas no lo traen).',
      'Las empresas de Zona Franca cuya ficha no trae código CAECR no se proponen (sí dan cédula por nombre).',
      'Sólo las entidades públicas traen web; las empresas sin web van a Descartadas y dependen del rescate para encontrar su sitio.',
      'Snapshot estático — requiere recarga para sumar ofertas nuevas.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos.',
    ],
  },
  {
    key: 'latam_curated_directory',
    name: 'Listas curadas gratuitas por país (universidades, reguladores, bolsas, exportadores, rankings) — capa común',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-LATAM-CURATED-1 (investigación 08-10-2026; CARGADA en Prod el 08-10-2026, autorizada: 7.106 filas de 16 países, verificadas por lectura el 14-10 y dadas por buenas por la dueña; desde SOURCES-LATAM-CURATED-PRIORITY-1 (decisión de la dueña 14-10) lo curado CON web va primero, hasta la mitad de la lectura, después la capa del país y al final lo curado sin web; antes iba detrás del país y no aparecía en ninguna corrida (CO×Salud, UY y PY×Servicios del 14-10); decisiones de la dueña 08-10: educación privada → Compañía de Servicios, uso autorizado de Merco, Great Place to Work, Statista, datosperu.org y Google News). Se mezcla con la capa gratuita de cada país (lo curado con web primero, hasta la mitad). Listas: SNIES e IPS con 50+ camas (CO), SUNEDU y emisores BVL (PE), aseguradoras SSN (AR), aseguradoras CMF (CL), exportadores de Pro Ecuador (EC), CONES (PY), universidades de Wikidata (14 países), Merco Empresas y Talento (15 países), Great Place to Work certificadas (MX y Centroamérica) y Forbes/Statista Mejores empleadores (MX, sólo marca de grande). Fuera: Pacto Global ONU (su robots.txt prohíbe rastrear el buscador), datosperu.org (Perú ya usa los trabajadores de SUNAT), MICI SEM y emisores CNV/CMF (sin sector). Carga: los extractores de scripts/source-catalog/latam-curated/ (ver README) escriben entradas JSONL y scripts/source-catalog/run-latam-curated-etl.ts --entries=… las une (dry-run por defecto; --apply con autorización).',
    countryCodes: ['CO', 'MX', 'PE', 'CL', 'AR', 'EC', 'BO', 'PY', 'CR', 'PA', 'GT', 'SV', 'HN', 'NI', 'DO', 'UY'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'public_dataset',
    url: 'https://www.datos.gov.co/',
    automationLevel: 'medium',
    recommendedUse:
      'Suma a la capa gratuita de cada país entidades que sus registros no ofrecen por industria: universidades y colegios (públicos en Gobierno, privados en Compañía de Servicios), aseguradoras, bancos y prestadores de salud de los reguladores, emisores en bolsa, exportadores, multinacionales y empresas de rankings (Merco, Great Place to Work, Pacto Global). Trae web cuando la lista la publica y marca empresa grande cuando la lista lo implica.',
    limitations: [
      'Varias listas no publican número fiscal: lo pone en la corrida el registro oficial del país por nombre, sólo con coincidencia fuerte.',
      'Lo que no tiene industria por el tipo de lista ni por el sector publicado no se ofrece.',
      'Snapshot estático — requiere recarga anual de cada lista.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos de personas.',
      'Rankings privados (Merco, GPTW, Statista): sólo nombre, sector y tamaño implícito; se revisan sus términos antes de cada carga.',
    ],
  },
  {
    key: 'hubspot_free_pool',
    name: 'Empresas libres de HubSpot (recicladas, en bolsa, sin dueño o con dueño desactivado)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_signal',
    nextAction:
      'HUBSPOT-FREE-POOL-SOURCE-1 (15-10-2026; detrás de ENABLE_HUBSPOT_FREE_POOL, apagada por defecto). Medido en el portal real: un flujo de HubSpot pone «Unqualified / lost» y 120 días después «Recycled» (194/201 muestras); al 15-10 había 7.132 recicladas, 40.526 en bolsas «Sales país», 2.231 sin dueño y 12.528 con dueño desactivado (sin clientes, sin negocio abierto, sin duplicadas). Decisión de la dueña (15-10): las cuatro bolsas entran, PRIMERO en cada búsqueda del Agente 1, en todos sus modos, y también para el Agente 2. Al aprobar se enlaza a la ficha de HubSpot (nunca se crea otra) y, con ENABLE_HUBSPOT_FREE_POOL_OWNER_WRITEBACK (escritura en HubSpot, requiere autorización), el vendedor pasa a ser el dueño si la empresa sigue libre en ese momento.',
    countryCodes: ['CO', 'MX', 'PE', 'CL', 'AR', 'EC', 'BO', 'PY', 'CR', 'PA', 'GT', 'SV', 'HN', 'NI', 'DO', 'UY', 'VE', 'BR', 'US', 'ES'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'other',
    url: 'https://app.hubspot.com/',
    automationLevel: 'high',
    recommendedUse:
      'Primera fuente de cada búsqueda: empresas que UBITS ya trabajó y que hoy nadie atiende. Traen sitio, contactos asociados y a menudo tamaño. Se piden por país (`pais`) y macro industria (`industriaespecifica`, misma taxonomía de 12); primero las más documentadas (más contactos). Una empresa libre que aparezca por cualquier otro camino (Tavily, Apollo, Claude, banco, árbol, competidores, proveedores, importar) deja de descartarse como «ya existe en HubSpot».',
    limitations: [
      'Sólo empresas con dominio, país y macro industria cargados en HubSpot.',
      'La macro industria de HubSpot a veces está mal: Claude confirma sector y tamaño antes de contar para la meta.',
      'No se vuelve a ofrecer una empresa que esta fuente ya propuso en los últimos 90 días.',
      'Libre ⇒ no cliente, sin negocio abierto y sin actividad de venta en los últimos 30 días.',
      'Reciclada a nombre de un vendedor activo ⇒ libre sólo tras 90 días sin actividad (11-12).',
      'Una ficha a nombre de quien busca nunca se ofrece: se descarta como «Ya es tuya en HubSpot» (11-12).',
    ],
    riskNotes: [
      'Sólo lectura de HubSpot al buscar; las empresas pasan a revisión humana.',
      'El cambio de dueño al aprobar es escritura en HubSpot de Producción y va por su propia bandera.',
      'Dos fichas de HubSpot con el mismo dominio ⇒ ni se enlaza ni se crea: revisión humana.',
    ],
  },
  {
    key: 'cr_sicop',
    name: 'SICOP Costa Rica (datos.go.cr)',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'connected_post_approval',
    connectionMode: 'offline_signal',
    nextAction:
      'Conectada como señal procurement B2G local. Snapshot parcial Ofertas 2024 con 4.998 proveedores cargados. El post-approval puede usar match local por cédula jurídica. No es fuente legal ni tributaria; no reemplaza Hacienda Costa Rica.',
    countryCodes: ['CR'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.datos.go.cr',
    automationLevel: 'medium',
    recommendedUse:
      'Señal procurement B2G para identificar empresas proveedoras/participantes en compras públicas de Costa Rica. Datasets XLSX publicados en datos.go.cr (portal CKAN oficial). Identifica empresas por cédula jurídica y nombre. Señal comercial de actividad con el Estado costarricense.',
    limitations: [
      'No es fuente legal ni tributaria — no valida cédula jurídica',
      'No reemplaza Hacienda CR (cr_hacienda_contribuyentes)',
      'Solo empresas que han participado como proveedoras/participantes en compras del Estado costarricense',
      'Datos vienen de datasets XLSX publicados en datos.go.cr — no API de consulta individual',
      'No incluye datos de contacto (emails, teléfonos)',
      'Fuente B2G procurement signal — human_review_required=true antes de prospección',
    ],
    riskNotes: [
      'Datos abiertos oficiales bajo portal datos.go.cr — riesgo legal bajo',
      'No usable como fuente fiscal — cr_hacienda_contribuyentes queda para P2 posterior',
    ],
  },

  // ── Panamá ──────────────────────────────────────────────────────────────────
  {
    key: 'pa_panamacompra_ruc_registry',
    name: 'PanamaCompraEnCifras — RUC por nombre (personas jurídicas proveedoras del Estado)',
    sellupUse: 'legal_validation',
    // SOURCES-PA-CLOSE-1: sustituida por el registro unido pa_ruc_registry (sus filas
    // entran en él). El Agente 1 ya no la consulta: sólo queda cargada.
    aiFlowStatus: 'snapshot_persisted',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-PA-CLOSE-1: SUSTITUIDA por «Registro unido de RUC de Panamá» (pa_ruc_registry), que incluye sus 6.699 proveedoras más las adjudicaciones 2022-2026, las entidades compradoras y los Grandes Contribuyentes de la DGI, con limpieza de nombres propia de Panamá. El Agente 1 ya no la consulta. Sus filas se borran (con autorización) cuando el registro unido esté cargado y verificado. La fila basura «000-2-2015» se borró el 07-10 (autorizado).',
    countryCodes: ['PA'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://v2.panamacompraencifras.gob.pa/',
    automationLevel: 'high',
    recommendedUse:
      'Panamá no publica un padrón de RUC abierto (el Registro Público pide usuario). El buscador público de proveedores de PanamaCompraEnCifras (Dirección General de Contrataciones Públicas) trae RUC y razón social de quienes participan en compras públicas. Se carga una fila por RUC de PERSONA JURÍDICA (tomo-folio-asiento): 6.700 empresas, el 98,1 % con nombre único. RUC seguro sólo cuando exactamente un RUC tiene ese mismo núcleo de nombre; un nombre de una sola palabra sin forma societaria queda como pista.',
    limitations: [
      'Sólo quienes han participado en compras públicas: una empresa que no aparece no significa que no exista.',
      'Nunca cédulas de personas naturales (E-…, N-…, PE-…, «8-123-456»).',
      'El buscador devuelve como mucho 10.000 resultados por consulta: se completa con consultas por forma societaria (S.A, INC, CORP, CONSORCIO, LTD, S. DE R).',
      'El servidor no envía su certificado intermedio: la carga le pasa a Node el oficial de DigiCert (nunca se desactiva la verificación).',
      'Se guarda el RUC sin el DV; el DV, cuando viene, queda aparte.',
    ],
    riskNotes: [
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
    ],
  },
  {
    key: 'pa_ruc_registry',
    name: 'Registro unido de RUC de Panamá (PanamaCompra + Grandes Contribuyentes DGI) — RUC por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-PA-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña; lo corrió ella) — 8.106 RUC (7.890 con nombre único): 7.836 sociedades proveedoras de PanamaCompraEnCifras (adjudicaciones 2022-2026, Convenio Marco y el buscador de proveedores), 61 entidades compradoras con RUC de entidad pública («8-NT-…») y los 297 Grandes Contribuyentes de la DGI (lista 2025); más 2.627 alias (pa_ruc_name_alias: siglas, nombre comercial —6.626 proveedoras lo publican—, otros nombres; nunca el nombre de un consorcio, corregido el 07-10 tras la 1.ª corrida). Verificado por lectura: Banco General, Cervecería Nacional, Nestlé (tomo corto 82-30-15216), Caja de Seguro Social (8-NT-2-4249), y por alias Copa Airlines, Estrella Azul (Industrias Lácteas), Ministerio de Salud y Manzanillo International Terminal dan su RUC; 0 correos guardados. Recarga: download-pa-panamacompra.py + extract-pa-panamacompra.py + extract-pa-dgi-large-taxpayers.py y run-pa-sources-etl.ts --apply --only=registry y luego --only=alias.',
    countryCodes: ['PA'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.panamacompraencifras.gob.pa/',
    automationLevel: 'high',
    recommendedUse:
      'RUC por nombre de Panamá en cada corrida del Agente 1, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). Une por RUC a quien vende al Estado (PanamaCompraEnCifras, DGCP), a las entidades públicas compradoras y a los Grandes Contribuyentes de la DGI (Resolución 201-3486 de 17-04-2025, Gaceta Oficial 30271-A: ingresos >= B/.20 millones y activos >= B/.60 millones). Se prueban variantes del nombre en orden (forma societaria escrita de cualquier manera, «Y Cía», sucursal, sigla o nombre comercial entre paréntesis o tras la forma, con o sin «Panamá», alcaldía = municipio). RUC seguro sólo cuando exactamente un RUC tiene esa clave; un nombre de una sola palabra necesita que la web lo confirme. Un Gran Contribuyente llega a la ficha como «gran contribuyente (DGI Panamá)», sin número de personas: no decide solo el filtro de tamaño. Con 105 nombres reales escritos como los dan Apollo, Tavily o Claude: 41 con RUC seguro (antes 13) y 9 pistas.',
    limitations: [
      'Sólo quien vende al Estado, compra como Estado o es Gran Contribuyente: una empresa privada mediana que no está en ninguno no aparece (Panamá no publica un padrón de RUC abierto; el Registro Público pide usuario y captcha).',
      'Las marcas que no son la razón social (BAC Credomatic, Super 99, Grupo Rey, ENSA) no se encuentran salvo que la fuente traiga el nombre comercial.',
      'Muchas entidades públicas (ACP, IDAAN, universidades, la mayoría de municipios) no publican su RUC en PanamaCompra: quedan sin RUC.',
      'La lista de la DGI es un PDF escaneado: se lee con OCR y cada RUC exige que dos lecturas coincidan; los nombres que el OCR destrozó se corrigieron a mano.',
      'No trae trabajadores: ninguna fuente abierta de Panamá los publica por empresa.',
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
    ],
    riskNotes: [
      'Un nombre repetido, genérico o de una sola palabra sin web que lo confirme no da un RUC seguro; queda como señal (p. ej. Petróleos Delta tiene un RUC en la DGI y otro en PanamaCompra).',
      'Sociedades antiguas con tomo de 1 o 2 dígitos («82-30-15216» = Nestlé) sólo se aceptan desde la DGI: por su forma son iguales a una cédula.',
    ],
  },
  {
    key: 'pa_free_directory',
    name: 'Directorio oficial de Panamá (PanamaCompra + Grandes Contribuyentes DGI + entidades) — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-PA-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña; lo corrió ella) — 608 filas (65 con web del correo; 10 dominios compartidos descartados): sociedades con al menos B/.1 millón adjudicado en 2022-2026 y macro dominante por UNSPSC (tabla de Paraguay), Grandes Contribuyentes de la DGI clasificados por la tabla revisada (210 de 256 sin UNSPSC) y 60 entidades compradoras con RUC (Gobierno). 250 con tamaño oficial «grande». Recarga: run-pa-sources-etl.ts --apply --only=directory.',
    countryCodes: ['PA'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.panamacompraencifras.gob.pa/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita del Agente 1 para Panamá: propone, por industria y antes de pagar a Apollo, sociedades con RUC (Grandes Contribuyentes de la DGI y entidades públicas primero; luego las que venden a más entidades). La industria sale de lo que venden al Estado (UNSPSC de los datos OCDS de PanamaCompra, licencia PDDL) con la tabla aprobada de Paraguay, de una tabla empresa → industria revisada por la dueña para los Grandes Contribuyentes, o es Gobierno para las entidades. La web sale del dominio del correo corporativo registrado en PanamaCompra (nunca se guarda el correo); sin web, la empresa va a Descartadas y el rescate la busca. Los Grandes Contribuyentes llevan el tamaño oficial «grande».',
    limitations: [
      'Sólo sociedades relevantes (Gran Contribuyente o >= B/.1 millón adjudicado en 2022-2026) y entidades con RUC publicado: una capa delgada (cientos, no miles), cargada hacia construcción.',
      'El código UNSPSC sólo existe en los datos OCDS hasta abril de 2024.',
      'Pocas filas traen web: la mayoría depende del rescate.',
      'No trae trabajadores; micro y pequeña no se pueden marcar (no hay fuente abierta).',
    ],
    riskNotes: [
      'Holdings, hoteles, casinos, universidades y nombres que no identifican el negocio quedan sin industria a propósito.',
    ],
  },
  // ── Nicaragua ──────────────────────────────────────────────────────────────
  {
    key: 'ni_ruc_registry',
    name: 'Registro unido de RUC de Nicaragua (Grandes Contribuyentes DGI + licencias sanitarias MINSA) — RUC por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-NI-CLOSE-2: CARGADO y verificado en Prod el 08-10-2026 (autorizado por la dueña; lo corrió ella) — 1.295 RUC (1.287 con nombre único): 505 Grandes Contribuyentes de la DGI (copias de 2019-2020 del Internet Archive) y 947 personas jurídicas con licencia sanitaria del MINSA (157 en las dos); más 976 alias (nombre comercial, sigla, nombre en la otra fuente; nunca el nombre de un establecimiento). Verificado por lectura: Casa Pellas, Cemex, Holcim, Laboratorios Ramos, Supermercados La Colonia y Coca-Cola dan su RUC; Banpro, Tip Top y Sinsa por alias; 0 correos ni teléfonos guardados. Con 90 nombres reales escritos como los dan Apollo, Tavily o Claude: 65 con RUC seguro y 3 pistas. Recarga: extract-ni-dgi-large-taxpayers.py + extract-ni-minsa-licenses.py y run-ni-sources-etl.ts --apply --only=registry y luego --only=alias.',
    countryCodes: ['NI'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://karplus.minsa.net.ni/kp-public/consultapublica/registroestablecimiento/indexConsultaLicencia.xhtml',
    automationLevel: 'high',
    recommendedUse:
      'RUC por nombre de Nicaragua en cada corrida del Agente 1, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). Une por RUC la «Consulta Grandes Contribuyentes» de la DGI (las tres copias que guardó el Internet Archive, septiembre de 2019 a marzo de 2020: el sitio de la DGI rechaza las conexiones desde fuera del país) y la consulta pública de licencias sanitarias del MINSA (KARPLUS, en vivo, sin captcha). Se prueban variantes del nombre en orden (forma societaria escrita de cualquier manera o cortada por la DGI a 50 caracteres, sigla o marca entre paréntesis o tras un guion, con o sin «Nicaragua»). RUC seguro sólo cuando exactamente un RUC tiene esa clave; un nombre de una sola palabra necesita que la web lo confirme. Un Gran Contribuyente llega a la ficha como «gran contribuyente (DGI Nicaragua)», sin número de personas: no decide solo el filtro de tamaño.',
    limitations: [
      'Sólo Grandes Contribuyentes (2019-2020) y empresas con licencia sanitaria del MINSA: una empresa mediana de otro sector no aparece (Nicaragua no publica un padrón de RUC alcanzable desde fuera).',
      'La lista de la DGI tiene seis años: altas posteriores no están y alguna empresa puede haber cerrado.',
      'La DGI corta la razón social a 50 caracteres; cuando el MINSA trae la entera, se guarda la del MINSA.',
      'No trae trabajadores: ninguna fuente alcanzable de Nicaragua los publica por empresa.',
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
    ],
    riskNotes: [
      'Un nombre repetido, genérico o de una sola palabra sin web que lo confirme no da un RUC seguro; queda como señal.',
      'Las licencias de personas naturales (cédula) nunca se guardan.',
    ],
  },
  {
    key: 'ni_free_directory',
    name: 'Directorio oficial de Nicaragua (Grandes Contribuyentes DGI + MINSA + Zonas Francas + CONAMI + entidades públicas) — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-NI-CLOSE-2: CARGADO y verificado en Prod el 08-10-2026 (autorizado por la dueña; lo corrió ella) — 996 empresas con RUC (16 con web), 441 con tamaño oficial «grande»: Salud 409, Consumo 223, Agroindustria 76, Retail 75, Industria 65, Energía 36, Construcción 33, Financieras 26, Tecnología 20, Transporte 17, Servicios 14, Gobierno 2. La tabla empresa → industria de los Grandes Contribuyentes (415 de 505) la armó Claude y la REVISA la dueña. Recarga: run-ni-sources-etl.ts --apply --only=directory.',
    countryCodes: ['NI'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://cnzf.gob.ni/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita del Agente 1 para Nicaragua: propone, por industria y antes de pagar a Apollo, empresas con RUC (Grandes Contribuyentes de la DGI primero, luego empresas de Zona Franca y las que tienen más licencias sanitarias vigentes). La industria sale de lo que la fuente oficial dice de la empresa: la sección del Directorio Industrial de la Comisión Nacional de Zonas Francas (2025), el tipo de licencia sanitaria del MINSA (medicamentos, dispositivos médicos y establecimientos de salud → Salud; alimentos y bebidas → Consumo), el registro de la CONAMI (microfinanzas) o una tabla empresa → industria para los Grandes Contribuyentes. Los Grandes Contribuyentes llevan el tamaño oficial «grande».',
    limitations: [
      'Sin trabajadores por empresa: micro y pequeña no se pueden marcar (no hay fuente alcanzable).',
      'Las empresas del MINSA no traen web: la mayoría depende del rescate.',
      'Holdings, hoteles, restaurantes, medios, consorcios y nombres que no identifican el negocio quedan sin industria a propósito.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
    ],
  },
  {
    key: 'ni_free_directory_web',
    name: 'Zonas Francas, microfinancieras y entidades públicas de Nicaragua con web — capa gratuita (sin RUC)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-NI-CLOSE-2: CARGADO y verificado en Prod el 08-10-2026 (autorizado por la dueña; lo corrió ella) — 201 entidades con web propia y sin RUC conocido: 97 entidades públicas (Gobierno), 57 de Industria, 22 microfinancieras de la CONAMI y 25 de Servicios, Agroindustria, Transporte y Construcción (Zona Franca); 0 correos y 0 webs de redes sociales. Recarga: run-ni-sources-etl.ts --apply --only=directory_web.',
    countryCodes: ['NI'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.conami.gob.ni/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita de Nicaragua para quien no tiene un RUC alcanzable pero sí web propia: empresas del Directorio Industrial de la CNZF (por su sección; la web sale del dominio de su correo corporativo, nunca el correo), microfinancieras registradas en la CONAMI (con la web que publica la CONAMI) y entidades públicas con web oficial .gob.ni o .edu.ni (ministerios, entes autónomos, empresas del Estado, alcaldías y universidades públicas; tabla del 07-10-2026 con DNS vigente).',
    limitations: [
      'Sin RUC: «una empresa, un vendedor» se apoya en la web.',
      'Sin web propia una ficha no entra (no hay forma segura de identificarla): quedan fuera 175 fichas (microfinancieras sin web y fichas de Zona Franca sin dominio propio).',
      'Muchas webs del Estado no responden desde fuera de Nicaragua aunque existan.',
    ],
    riskNotes: [
      'Un dominio usado por dos o más entidades (correo de grupo) no se usa.',
      'Nunca se guardan correos, contactos ni teléfonos.',
    ],
  },
  // ── Venezuela ──────────────────────────────────────────────────────────────
  {
    key: 've_rif_registry',
    name: 'Registro unido de RIF de Venezuela (Bolsa de Caracas + SUDEASEG + SUNAVAL + GLEIF + webs oficiales) — RIF por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-VE-CLOSE-1: CARGADO y verificado en Prod el 13-10-2026 (autorizado por la dueña; migración 146 aplicada) — 636 RIF distintos con verificador (628 con nombre único): 113 emisoras y 35 casas de bolsa de la Bolsa de Caracas, 239 reguladas de la SUDEASEG, 155 de la SUNAVAL (2022), 76 de GLEIF y 93 webs oficiales que muestran su RIF; más 138 alias (0 huérfanos). Verificado por lectura: Seguros Caracas, Banco Nacional de Crédito, Bancamiga, Banesco, La Mundial de Seguros y Netuno dan su RIF; Cobeca y Digitel por alias; Cemex (dos RIF) queda como pista. Con 57 nombres de prensa y rankings: 3 RIF seguros — la cobertura está en finanzas, seguros, cotizadas y entes públicos. Recarga: extract-ve-official-sources.py y run-ve-sources-etl.ts --apply --only=registry y luego --only=alias.',
    countryCodes: ['VE'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.sudeaseg.gob.ve/sujetos-regulados',
    automationLevel: 'high',
    recommendedUse:
      'RIF por nombre de Venezuela en cada corrida del Agente 1, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). Une por RIF las emisoras y casas de bolsa de la Bolsa de Caracas (consulta pública de su web), los sujetos regulados personas jurídicas de la SUDEASEG (aseguradoras, medicina prepagada, corretaje, reaseguro), los registros de la SUNAVAL (copia del Internet Archive de 2022), GLEIF y las webs oficiales que muestran su RIF. Se prueban variantes del nombre en orden (forma societaria al principio, en medio o al final, «Banco Universal» o «Casa de Bolsa» detrás, sigla entre paréntesis, con o sin «Venezuela», sin «Corporación»). RIF seguro sólo cuando exactamente un RIF tiene esa clave; un nombre de una sola palabra necesita que la web lo confirme.',
    limitations: [
      'Sólo empresas que cotizan o emiten valores, reguladas del sector asegurador y del mercado de valores, personas jurídicas con LEI y webs que muestran su RIF: una empresa privada fuera de esas listas no aparece.',
      'La copia de la SUNAVAL es de 2022: altas posteriores no están y alguna puede haber cerrado.',
      'No trae trabajadores: ninguna fuente alcanzable de Venezuela los publica por empresa.',
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
    ],
    riskNotes: [
      'Un nombre repetido, genérico o de una sola palabra sin web que lo confirme no da un RIF seguro; queda como señal.',
      'Las personas naturales de la SUDEASEG (agentes y corredores) nunca se leen ni se guardan.',
    ],
  },
  {
    key: 've_free_directory',
    name: 'Directorio de Venezuela con RIF (Bolsa de Caracas + SUDEASEG + SUNAVAL + webs oficiales) — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-VE-CLOSE-1: CARGADO y verificado en Prod el 13-10-2026 (autorizado por la dueña; tablas empresa → industria APROBADAS, empresas del Estado a su industria) — 573 entidades con RIF: Financieras 337, Servicios 58, Gobierno 53, Industria 27, Consumo 25, Agroindustria 16, Tecnología 15, Transporte 13, Salud 11, Retail 11, Construcción 4, Energía 3. Corridas 14-10-2026: VE×Financieras 10/10 y VE×Gobierno 10/10 gratis con RIF y web, US$0. El dominio de un correo de la Bolsa sólo cuenta si su página lo confirma (bancofederal.com, 14-10). Recarga: discover-ve-company-webs.mts y run-ve-sources-etl.ts --web-map=… --apply --only=directory.',
    countryCodes: ['VE'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.bolsadecaracas.com/emisoras/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita del Agente 1 para Venezuela: propone, por industria y antes de pagar a Apollo, entidades con RIF (empresas que cotizan primero, luego aseguradoras, casas de bolsa y reguladas de la SUNAVAL). La industria sale de lo que la fuente dice de la entidad: una tabla para las empresas del Estado (a su industria; medios del Estado en Gobierno), una tabla empresa → industria leída del objeto social de cada emisora de la Bolsa de Caracas y la SUNAVAL, la categoría de la SUDEASEG (todo Seguros y Servicios Financieros), las casas de bolsa (Financieras), el tipo de la SUNAVAL (fondos, calificadoras y asesores → Financieras; contadores → Servicios) y una tabla para las empresas con web comprobada. La web sale de la ficha de la Bolsa, de la web oficial o de una búsqueda por nombre comprobada con la propia página.',
    limitations: [
      'Tamaño para 110 de 728: 13 bancos (trabajadores de SUDEBAN, junio de 2022), 15 aseguradoras (tramo «grande» por primas de la SUDEASEG 2024), 78 entes públicos (cargos presupuestados de la ONAPRE 2016) y 4 empresas de Great Place to Work (no oficial). El resto sin tamaño: decide lo que traigan los demás pasos.',
      'Muy cargada hacia Seguros y Servicios Financieros; en Retail, Tecnología o Salud son pocas decenas.',
      'Las reguladas de la SUDEASEG casi nunca traen web: dependen de la búsqueda por nombre o del rescate.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'Holdings y empresas cuyo objeto social no identifica el negocio quedan sin industria a propósito.',
    ],
  },
  {
    key: 've_free_directory_web',
    name: 'Entes públicos, universidades y empresas de Venezuela con web propia — capa gratuita (sin RIF)',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-VE-CLOSE-1: CARGADO y verificado en Prod el 13-10-2026 (autorizado por la dueña) — 155 entidades con web propia y sin RIF conocido: entes públicos de 645 dominios comprobados (los que muestran RIF van con RIF a ve_free_directory), universidades privadas, empresas del Estado y empresas con web comprobada; 0 correos y 0 redes sociales. Recarga: run-ve-sources-etl.ts --apply --only=directory_web.',
    countryCodes: ['VE'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'public_dataset',
    url: 'https://www.wikidata.org/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita de Venezuela para quien no tiene un RIF alcanzable pero sí web propia: entes públicos (Gobierno), universidades privadas (Compañía de Servicios) y empresas con web comprobada (tabla empresa → industria). Cada web se abrió una vez y sólo entra si responde y es de la entidad (fuera dominios en venta, webs de otro país, redes sociales, medios, clubes, ONG y gremios).',
    limitations: [
      'Sin RIF: «una empresa, un vendedor» se apoya en la web.',
      'Muchas webs del Estado venezolano no responden desde fuera del país: quedan fuera aunque el ente exista.',
    ],
    riskNotes: [
      'Un dominio usado por dos o más entidades no se usa.',
      'Nunca se guardan correos, contactos ni teléfonos.',
    ],
  },
  {
    key: 'pa_panamacompra_convenio',
    name: 'PanamaCompra Convenio Marco',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'connected_post_approval',
    connectionMode: 'offline_signal',
    nextAction:
      'Conectada como señal procurement B2G local. Snapshot parcial de proveedores de Convenio Marco con 447 proveedores cargados. El post-approval puede usar match local por RUC. No es fuente legal ni tributaria; no valida RUC ni reemplaza DGI Panamá ni Registro Público. El RUC por nombre en cada corrida usa otra carga más amplia: «Registro unido de RUC de Panamá» (pa_ruc_registry). Los dominios de correo de estas proveedoras (sólo el dominio) dan la web a la capa gratuita.',
    countryCodes: ['PA'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.panamacompra.gob.pa/Inicio/',
    automationLevel: 'medium',
    recommendedUse:
      'Señal procurement B2G para identificar proveedores registrados en convenios marco del Estado panameño. API ASMX pública. Entrega RUC, nombre, contacto, representante y convenios asociados. Cobertura limitada a Convenio Marco.',
    limitations: [
      'No es fuente legal — no valida RUC como fuente fiscal oficial',
      'No es fuente tributaria — no reemplaza DGI Panamá',
      'No reemplaza Registro Público de Panamá',
      'Cobertura limitada a proveedores de Convenio Marco — no cubre toda la contratación pública',
      'No entrega adjudicaciones generales en bulk',
      'No entrega montos históricos en bulk',
      'API ASMX con formato form-urlencoded — puede cambiar sin aviso',
      'Fuente B2G procurement signal — human_review_required=true antes de prospección',
    ],
    riskNotes: [
      'API pública sin credenciales — riesgo de rate limiting o cambio de API sin aviso',
      'No usar como fuente legal, fiscal ni de validación de identidad',
      'No usar searchOrderList ni ListarActosParametros (requieren sesión)',
    ],
  },

  // ── El Salvador ──────────────────────────────────────────────────────────────
  {
    key: 'sv_comprasal',
    name: 'COMPRASAL El Salvador',
    sellupUse: 'commercial_signal',
    aiFlowStatus: 'signal_connected_read_only',
    connectionMode: 'read_only_signal',
    nextAction:
      '19 señales disponibles. Requiere revisión humana antes de asociar a cuentas.',
    countryCodes: ['SV'],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'manual_signal_only',
    type: 'procurement',
    url: 'https://www.comprasal.gob.sv',
    automationLevel: 'medium',
    recommendedUse:
      'Señal procurement B2G para identificar proveedores adjudicados en compras públicas de El Salvador. API REST pública de COMPRASAL. Entrega proveedor, nombre comercial, institución, monto, fecha y código de proceso. No valida identidad fiscal; usar como señal débil con revisión humana antes de asociar a una cuenta.',
    limitations: [
      'No es fuente legal — no valida identidad fiscal',
      'No es fuente tributaria — no reemplaza Ministerio de Hacienda El Salvador',
      'No reemplaza CNR / Registro de Comercio de El Salvador',
      'No expone NIT ni NRC del proveedor en endpoints públicos',
      'No permite post-approval automático por identificador fiscal',
      'Solo señal débil por nombre — matching_mode = name_only_review_required',
      'Cubre adjudicaciones públicas disponibles en COMPRASAL, no el universo privado',
      'Fuente B2G procurement signal — human_review_required=true antes de prospección',
    ],
    riskNotes: [
      'API pública sin credenciales — riesgo de rate limiting o cambio de API sin aviso',
      'No usar como fuente legal, fiscal ni de validación de identidad',
      'No usar para post-approval automático — sin NIT/NRC públicos',
      'No llamar /api/v1/procesos ni endpoints autenticados de personas',
    ],
  },
  {
    key: 'sv_nit_registry',
    name: 'Listados de Hacienda con NIT (Grandes Contribuyentes 2019, Grandes y Medianos 2012, Zonas Francas y entidades 2014) — NIT por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-SV-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña): 3.241 NIT (3.237 con nombre único; 1.059 grandes y 1.611 medianos contribuyentes; 600 entidades públicas y alcaldías de 2014) + 567 alias (sv_nit_name_alias). Fuera: 482 NIT de personas naturales (nunca se guardan), 9 sucesiones/uniones de personas/consorcios y 1 NIT viejo de institución reemplazado. Con 111 nombres reales: 72 con NIT seguro, 0 ambiguos. Verificado por lectura: Banco Agrícola, AFP Confía, Ministerio de Salud, Telemóvil, Universidad Don Bosco, Superintendencia del Sistema Financiero y Pollo Campero dan un único NIT correcto. Recarga: extract-sv-official-sources.py sobre los textos de sv-pdf-text.swift y scripts/source-catalog/run-sv-sources-etl.ts --apply --only=registry --confirm y luego --only=alias --confirm.',
    countryCodes: ['SV'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://web.archive.org/web/20190923155602/https://www.mh.gob.sv/downloads/pdf/700-DGII-AV-2018-20963.pdf',
    automationLevel: 'high',
    recommendedUse:
      'NIT por nombre de El Salvador en cada corrida del Agente 1, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). Une los listados públicos de Hacienda que traían el NIT: Grandes Contribuyentes de la DGII al 15-01-2019 (copia de archive.org: ya no está en mh.gob.sv), Grandes y Medianos Contribuyentes al 31-07-2012, usuarias de Zonas Francas, DPA y Servicios Internacionales (2014), entidades del Gobierno Central, autónomas y hospitales (2014) y las 262 alcaldías (2014). Cada NIT pasa el dígito verificador. El nombre se limpia por su estructura («S.A. DE C.V.», «LTDA. DE C.V.», «DE R.L.», «S. EN C. DE C.V.», «S.E.M.», «SUCURSAL EL SALVADOR»…), con alias (nombre en otro listado, sigla entre paréntesis, «AFP X», ministerio por su primera palabra) y variantes del candidato (con o sin «(de) El Salvador», parte antes de la coma, clave de alcaldía o ministerio). NIT seguro sólo cuando exactamente un NIT tiene esa clave; un nombre de una sola palabra necesita que la web lo confirme.',
    limitations: [
      'Sólo grandes y medianos contribuyentes (2012/2019), Zonas Francas y entidades públicas: una empresa más nueva o pequeña no aparece (Tigo, Claro, Walmart, Unicomer, Teleperformance no están con ese nombre).',
      'El tramo de contribuyente se decide por impuestos y ventas (Hacienda, criterios de 2012), no por trabajadores, y no es vigente: queda en la ficha y no decide el tamaño.',
      'Las 262 alcaldías son las anteriores a la reforma municipal de mayo de 2024 (hoy distritos de 44 municipios): su NIT puede no ser el del municipio nuevo.',
      'Los listados mezclan personas naturales: su nombre y su NIT nunca se guardan.',
    ],
    riskNotes: [
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
      'Un NIT viejo de una institución (p. ej. la Superintendencia del Sistema Financiero antes de 2011) se descarta si la lista de entidades de 2014 le da otro.',
    ],
  },
  {
    key: 'sv_comprasal_directory',
    name: 'Proveedores de COMPRASAL con NIT de Hacienda — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-SV-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (tabla de palabras y carga aprobadas por la dueña): 157 empresas de 3.671 proveedoras de COMPRASAL 2025-2026 (fuera 1.921 sin NIT en los listados, 1.398 personas naturales, 158 sin industria dominante, 25 con menos de US$ 50.000, 8 entidades públicas y 3 consorcios); 53 de Salud, 21 de Tecnología. Carga: scripts/source-catalog/run-sv-sources-etl.ts --apply --only=directory --confirm. SOURCES-SV-COMPANY-WEB-1 (08-10, autorizado): 36 de las 157 con web comprobada (la dirección sale de su nombre y su propia página la nombra; scripts/source-catalog/discover-sv-company-webs.mts), escrita en Prod y verificada por lectura.',
    countryCodes: ['SV'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.comprasal.gob.sv',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita salvadoreña por industria: sociedades que el Estado contrató en COMPRASAL (API pública, adjudicaciones 2025-2026) y que llevan a UN solo NIT de los listados de Hacienda por su razón social. La industria sale de las palabras de lo que venden al Estado (medicamentos, software, construcción, combustibles, vigilancia…; tabla aprobada por la dueña el 07-10-2026). Sólo entran con al menos US$ 50.000 adjudicados; primero las que venden a más instituciones. Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí.',
    limitations: [
      'COMPRASAL no publica NIT ni web del proveedor: sin NIT único en los listados de Hacienda la empresa no entra; sólo 36 de 157 llevan web (comprobada por su nombre), el resto depende del rescate.',
      'Sólo empresas que venden al Estado y que ya eran grandes o medianas contribuyentes en 2012/2019.',
      'La industria sale de lo que venden al Estado: fiestas, papelería, publicidad y capacitación no se proponen.',
      'Snapshot estático — requiere recarga para sumar adjudicaciones nuevas.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'De COMPRASAL no se guardan accionistas, beneficiarios ni personas naturales.',
    ],
  },
  {
    key: 'sv_large_taxpayer_directory',
    name: 'Grandes Contribuyentes de El Salvador (DGII 2019) sin COMPRASAL — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-SV-LARGE-TAXPAYERS-1: tabla NIT → industria APROBADA por la dueña el 08-10-2026; carga AUTORIZADA y HECHA el 08-10-2026 (581 filas, verificadas por lectura en Prod): 581 de los 860 Grandes Contribuyentes de 2019 que no venden al Estado (137 Industria, 116 Finanzas y seguros, 66 Consumo, 59 Energía, 42 Construcción e inmuebles, 35 Agro, 34 Retail, 29 Transporte, 23 Servicios, 20 Salud, 20 Tecnología), 72 con web comprobada; 279 sin industria segura. Siguiente: una corrida SV×Retail o SV×Finanzas tras el merge.',
    countryCodes: ['SV'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://web.archive.org/web/20190923155602/https://www.mh.gob.sv/downloads/pdf/700-DGII-AV-2018-20963.pdf',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita salvadoreña por industria para las empresas grandes que NO venden al Estado (bancos, cooperativas, maquilas, alimentos, retail, energía, telecomunicaciones): la lista de Grandes Contribuyentes de la DGII (2019) con NIT, clasificada por NIT en una tabla que Claude armó con la razón social, lo que se sabe de cada empresa y su web cuando sale de su nombre, aprobada por la dueña el 08-10-2026 (como la de Panamá). Va detrás de las proveedoras de COMPRASAL de la misma industria.',
    limitations: [
      'La lista es de 2019: algunas empresas pueden haber cambiado de nombre, fusionado o cerrado.',
      'Gran contribuyente es por impuestos y ventas, no por trabajadores: el filtro de tamaño y el rescate deciden.',
      'Sólo 72 de 581 con web comprobada; el resto depende del rescate para encontrar su sitio.',
      'Sin industria segura (279): holdings, «Inversiones X», siglas opacas, hoteles, restaurantes, medios, universidades.',
    ],
    riskNotes: [
      'La industria es una clasificación por NIT revisada a mano, no un dato oficial de actividad.',
    ],
  },
  {
    key: 'sv_public_entities',
    name: 'Instituciones públicas de El Salvador (Portal de Transparencia + COMPRASAL, NIT de Hacienda 2014) — capa gratuita de Gobierno',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-SV-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña): 161 instituciones vigentes (120 con web institucional, 112 con NIT; 14 ministerios, 105 organismos nacionales, 26 hospitales y universidades, 12 municipios nuevos). Fuera: 210 alcaldías anteriores a la reforma de 2024, 220 compradoras sin web ni NIT, 2 ONG y 1 registro de prueba. Carga: scripts/source-catalog/run-sv-sources-etl.ts --apply --only=public --confirm.',
    countryCodes: ['SV'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.transparencia.gob.sv',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita de Gobierno de El Salvador: las instituciones que hoy publican en el Portal de Transparencia o compran en COMPRASAL (ministerios, autónomas, hospitales, municipios de la reforma de 2024), con la web de su dominio institucional (sólo si la dirección las nombra: sigla, iniciales o una palabra distintiva) y, si su nombre o su sigla lleva a la lista de entidades de Hacienda de 2014, su NIT.',
    limitations: [
      'Los 44 municipios nuevos no tienen NIT publicado; muchos sólo publican correos gratuitos (quedan fuera si no hay web).',
      'Los hospitales comparten salud.gob.sv: entran por su NIT, sin web propia.',
      'El NIT de 2014 puede no reflejar reorganizaciones posteriores.',
    ],
    riskNotes: [
      'Del Portal de Transparencia sólo se usa el dominio institucional; nunca el nombre ni el correo del oficial de información.',
    ],
  },
  {
    key: 'gt_nit_registry',
    name: 'Registro unido de NIT de Guatemala (Guatecompras + SAT + RGAE) — NIT por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-GT-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña): 14.293 NIT (14.279 con nombre único, 221 con verificador K) — 7.223 proveedores de Guatecompras 2023-2026 (sociedades, asociaciones, cooperativas; sin personas individuales ni copropiedades), 675 entidades compradoras (341 municipalidades, ministerios, autónomas, USAC), 6.339 agentes de retención del IVA de la SAT (01-04-2026) y las 6.245 sociedades del RGAE; más 753 alias (gt_nit_name_alias, 644 NIT). Verificado por lectura: Banco Industrial, Avianca, Cofiño Stahl, INFOM, Municipalidad de Cobán y Universidad Rafael Landívar dan un único NIT correcto. Recarga: extract-gt-guatecompras-parties.py sobre los JSONL anuales de data.open-contracting.org (publicación 142), extract-gt-sat-iva-agents.py sobre el PDF de la SAT, y scripts/source-catalog/run-gt-sources-etl.ts --apply --only=registry y luego --only=alias.',
    countryCodes: ['GT'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.guatecompras.gt/',
    automationLevel: 'high',
    recommendedUse:
      'NIT por nombre de Guatemala en cada corrida del Agente 1, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita): une por NIT a quien vende al Estado (Guatecompras, datos abiertos OCDS del MINFIN, CC BY 4.0), a las entidades públicas compradoras (municipalidades, ministerios, autónomas, USAC, hospitales), a los grandes contribuyentes del listado de agentes de retención del IVA de la SAT y al RGAE. Cada NIT pasa el dígito verificador (módulo 11, con K). Se prueban variantes del nombre en orden (forma societaria escrita de cualquier manera, «Y Compañía», sucursal, sigla final, nombre comercial tras la forma, con o sin «de Guatemala», clave de municipalidad sin el departamento). NIT seguro sólo cuando exactamente un NIT tiene esa clave; un nombre de una sola palabra necesita que la web lo confirme. Con 60 nombres reales escritos como los dan Apollo, Tavily o Claude: 44 con NIT seguro (antes 10 con el RGAE sólo); 27 de 28 entidades públicas.',
    limitations: [
      'Sólo quien vende al Estado, compra como Estado o es agente de retención del IVA: una empresa privada mediana que no está en ninguno no aparece.',
      'Las marcas que no son la razón social (Tigo, Walmart, Banrural, BAC, EEGSA, Energuate) no se encuentran.',
      'No trae trabajadores ni ingresos: ninguna fuente abierta de Guatemala los publica por empresa. SOURCES-GT-SIZE-1: un NIT que es agente de retención del IVA de la SAT llega a la ficha como tramo «agente de retención del IVA (SAT Guatemala)», señal de empresa grande que el filtro de tamaño registra pero no usa para aprobar ni descartar; no estar en la lista no prueba que sea pequeña.',
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas.',
    ],
    riskNotes: [
      'Un nombre repetido, genérico o de una sola palabra sin web que lo confirme no da un NIT seguro; queda como señal.',
      'El listado de la SAT se baja a mano (el portal pide pasar un control anti-robots) o de la copia pública de archive.org.',
    ],
  },
  {
    key: 'gt_guatecompras_directory',
    name: 'Proveedores del Estado Guatecompras — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-GT-CLOSE-1: CARGADO y verificado en Prod el 07-10-2026 (autorizado por la dueña): 1.705 sociedades (998 agentes del IVA) de 6.059 con adjudicaciones en 2023-2026 (fuera 2.836 poco relevantes, 1.518 sin industria dominante, 961 sin adjudicación propia, 8 consorcios), 748 con dominio de correo corporativo (202 dominios de grupo compartidos descartados). Recarga: run-gt-sources-etl.ts --apply --only=directory.',
    countryCodes: ['GT'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.guatecompras.gt/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita guatemalteca por industria: sociedades a las que el Estado adjudicó contratos entre 2023 y 2026 (Guatecompras, datos abiertos OCDS, CC BY 4.0). La industria sale de lo que venden al Estado (clase UNSPSC de los artículos, la misma tabla UNSPSC → industria aprobada para Paraguay). Sólo entran las relevantes: agentes de retención del IVA de la SAT (contribuyentes especiales) o con al menos Q5 millones adjudicados; primero los agentes del IVA, luego las que venden a más entidades. Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí. Cada empresa llega con su NIT, su razón social y, si lo tiene, el dominio de su correo corporativo como web.',
    limitations: [
      'Sólo empresas que venden al Estado: las que no tienen adjudicaciones no aparecen.',
      'Sin personas individuales, copropiedades ni consorcios. No hay tamaño oficial: la relevancia (agente del IVA o monto) no es un número de trabajadores.',
      'La industria sale de lo que venden al Estado: viajes, comida, alojamiento, educación y servicios comunitarios no se proponen; Gobierno tampoco (las entidades públicas son compradoras, no proveedoras).',
      'Sin correo corporativo, la empresa va a Descartadas y depende del rescate para encontrar su sitio.',
      'Snapshot estático — requiere recarga para sumar adjudicaciones nuevas.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos: sólo el dominio corporativo.',
    ],
  },

  // ── Paraguay ────────────────────────────────────────────────────────────────
  {
    key: 'py_set_registry',
    name: 'Padrón de RUC SET/DNIT — RUC por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-PY-CLOSE-1: RECARGADO y verificado en Prod el 07-10-2026 (autorizado): 99.319 sociedades activas (RUC 80…) del padrón público de RUC de la DNIT, con 3.762 alias, con el núcleo nuevo (forma societaria reconocida por su estructura: E.A.S., SAECA…; sin el paréntesis final), sus alias (py_set_name_alias: siglas como COPACO o ANDE, partes del nombre, clave de entidad pública) y el tamaño MIPYME declarado a la DNCP. Recarga: bajar ruc0..9.zip de dnit.gov.py («listado de RUC con sus equivalencias») y correr scripts/source-catalog/run-py-set-registry-etl.ts --dir=… --dncp-api=<fichas DNCP> --apply (con SELLUP_ALLOW_LARGE_SOURCE_IMPORT=true y SELLUP_CONFIRMED_SOURCE_KEY=py_set_registry).',
    countryCodes: ['PY'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.dnit.gov.py/',
    automationLevel: 'high',
    recommendedUse:
      'Padrón público de RUC de la DNIT de Paraguay: sociedades y entidades públicas activas (RUC 80…). En cada corrida del Agente 1 completa el RUC por nombre de empresa, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). El RUC se guarda con su dígito verificador (por ejemplo 80002201-7). Se prueban variantes del nombre en orden (forma societaria escrita de cualquier manera, sigla del padrón, con o sin «de Paraguay», clave de entidad pública que iguala «Gobernación de Central» con «GOBERNACION DEPARTAMENTO CENTRAL» y «Municipalidad de Asunción» con «MUNICIPALIDAD DE LA CIUDAD DE ASUNCION»). RUC seguro sólo cuando exactamente un RUC tiene esa clave; un nombre de una sola palabra necesita que la web lo confirme. Si la sociedad declaró a la DNCP ser micro, pequeña o mediana, ese tramo llega al filtro de tamaño.',
    limitations: [
      'Sólo RUC 80… activos: no incluye personas físicas.',
      'El padrón no trae sector, actividad ni tamaño; el tamaño sólo llega si la sociedad lo declaró a la DNCP.',
      'Las marcas que no son la razón social (Tigo, Stock, Superseis, Pechugón…) no se encuentran.',
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas.',
    ],
    riskNotes: [
      'Un nombre repetido, genérico o de una sola palabra sin web que lo confirme no da un RUC seguro; queda como señal.',
      'Los fideicomisos, sindicatos y asociaciones de funcionarios no aportan alias (no son la empresa que nombran).',
    ],
  },
  {
    key: 'py_dncp_directory',
    name: 'Proveedores del Estado DNCP — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-PY-CLOSE-1 (tabla UNSPSC aprobada por la dueña el 06-10-2026): CARGADO y verificado en Prod el 07-10-2026 (autorizado): 1.127 sociedades (sobre 3.618 proveedoras de 2022-2026: fuera 1.200 MIPYME declaradas, 603 no activas, 590 consorcios o personas físicas, 98 sin industria dominante), 791 con web declarada o dominio del correo corporativo. Recarga: bajar awa-masivo.zip de cada año (contrataciones.gov.py/images/opendata-v3/final/ocds/<AÑO>/), correr scripts/source-catalog/extract-py-dncp-suppliers.py summary y profiles, y luego scripts/source-catalog/run-py-dncp-directory-etl.ts --suppliers=… --dncp-api=… --dir=<padrón DNIT> --apply.',
    countryCodes: ['PY'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://www.contrataciones.gov.py/datos/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita paraguaya por industria: sociedades (RUC 80…) activas en el padrón de la DNIT a las que el Estado adjudicó contratos entre 2022 y 2026 (datos abiertos OCDS de la DNCP, licencia CC BY 4.0). La industria sale de lo que venden al Estado (clase UNSPSC de lo adjudicado, tabla UNSPSC → industria) y se ordenan por cuántas entidades distintas les compran. Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí. Cada empresa llega con su RUC, su razón social del padrón y, cuando la DNCP la publica, su web (o el dominio de su correo corporativo).',
    limitations: [
      'Sólo empresas que venden al Estado: las que no tienen adjudicaciones no aparecen.',
      'Sin consorcios ni personas físicas, y sin las que declararon a la DNCP ser micro, pequeña o mediana (Ley 4457: hasta 50 trabajadores). Las grandes no declaran tamaño.',
      'La industria sale de lo que venden al Estado: viajes, comida, alojamiento, educación y servicios comunitarios no se proponen; Gobierno tampoco (las entidades públicas son compradoras, no proveedoras).',
      'Sin web declarada ni correo corporativo, la empresa va a Descartadas y depende del rescate para encontrar su sitio.',
      'Snapshot estático — requiere recarga para sumar adjudicaciones nuevas.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos: sólo el dominio corporativo.',
    ],
  },

  // ── Uruguay ─────────────────────────────────────────────────────────────────
  {
    key: 'uy_rupe_registry',
    name: 'RUPE (Registro Único de Proveedores del Estado) — RUT por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-UY-CLOSE-1: RECARGADO y verificado en Prod el 13-10-2026 (autorizado por la dueña; 17 filas viejas borradas) con el RUPE de setiembre de 2026 completo: 30.315 organizaciones vigentes (20.451 activas y 9.864 en ingreso; antes 17.785, sólo activas con S.A./S.R.L./SAS/Ltda.) — suma cooperativas, mutualistas, asociaciones y entes del Estado; fuera personas, consorcios y disueltas — más 2.282 alias (uy_rupe_name_alias: sigla, partes del nombre, nombre de la mutualista antes del descriptor y siglas oficiales de los entes: UTE, OSE, ANCAP, BROU, BPS…). Medido con 106 empresas grandes uruguayas: RUT fuerte 20 → 26, más 14 de una sola palabra que se vuelven fuertes cuando su web lo confirma. Recarga: bajar rupe-<mes>-<año>.csv (catalogodatos.gub.uy, «arce-registro-unico-de-proveedores-del-estado-rupe-<año>») y correr scripts/source-catalog/run-uy-sources-etl.ts --rupe=… --apply --confirm --only=registry --prune-stale (SELLUP_ALLOW_LARGE_SOURCE_IMPORT=true y SELLUP_CONFIRMED_SOURCE_KEY=uy_rupe_registry) y luego --only=alias.',
    countryCodes: ['UY'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://catalogodatos.gub.uy/',
    automationLevel: 'high',
    recommendedUse:
      'Registro Único de Proveedores del Estado de Uruguay (RUPE, de ARCE, publicado en catalogodatos.gub.uy): organizaciones vigentes (empresas, cooperativas, mutualistas, asociaciones y entes del Estado). En cada corrida del Agente 1 completa el RUT por nombre de empresa, para todos los proveedores (Apollo, Tavily, Claude y la capa gratuita). Se prueban variantes del nombre en orden (forma societaria escrita de cualquier manera, sigla del RUPE, con o sin «(del) Uruguay», nombre de la mutualista sin su descriptor, sigla oficial del ente). RUT seguro sólo cuando exactamente un RUT tiene esa clave; un nombre de una sola palabra necesita que su web lo confirme y que sea una sociedad anónima o una institución (no una S.R.L. homónima), salvo la sigla oficial de un ente.',
    limitations: [
      'Sólo organizaciones que alguna vez se inscribieron como proveedoras del Estado: las demás no aparecen.',
      'Las marcas que no son la razón social (Tienda Inglesa, Disco, Movistar, Montes del Plata…) no se encuentran.',
      'No se guardan personas físicas ni domicilios; Uruguay no publica tamaño por empresa.',
      'Sin coincidencias aproximadas: cada variante del nombre debe coincidir exactamente.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas.',
    ],
    riskNotes: [
      'Un nombre repetido, genérico o de una sola palabra sin web que lo confirme no da un RUT seguro; queda como señal.',
      'Los sindicatos, clubes y asociaciones de funcionarios no aportan alias (no son la empresa que nombran).',
    ],
  },
  {
    key: 'uy_arce_directory',
    name: 'Proveedores adjudicados de ARCE (OCDS 2022-2025) — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-UY-CLOSE-1: CARGADO y verificado en Prod el 13-10-2026 (tabla del catálogo SICE, corte y carga aprobados por la dueña): 2.315 organizaciones de 16.716 proveedores adjudicados 2022-2025 (fuera 8.509 no vigentes en el RUPE o personas, 4.915 con menos de US$ 50.000, 737 sin industria dominante, 191 sin adjudicación desde 2024, 49 entes del Estado). Web: 567 de 2.315 (Tecnología 69/211, Salud 99/326, Industria 121/367, Construcción 95/377, Servicios 95/595): la del Directorio de Empresas Industriales del MIEM, la de los prestadores del MSP o la comprobada por su nombre (485; su propia página la nombra, un nombre débil sólo junto a su forma societaria; scripts/source-catalog/discover-uy-company-webs.mts). El resto la busca el rescate con Claude en la corrida (opción B elegida por la dueña). Tabla y corte APROBADOS por la dueña el 13-10-2026; recarga del 13-10 con dos decisiones suyas: primero las que tienen web y «equipos de servicio eléctrico» (4-2-6) en Industria. Carga: extract-uy-ocds-suppliers.py sobre ocds-2022..2025.zip (catalogodatos.gub.uy, «arce-datos-historicos-de-compras») y el catálogo imp_catalogo.tgz, y luego scripts/source-catalog/run-uy-sources-etl.ts --apply --confirm --only=directory.',
    countryCodes: ['UY'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://catalogodatos.gub.uy/dataset/arce-datos-historicos-de-compras',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita uruguaya por industria: organizaciones vigentes del RUPE a las que el Estado adjudicó al menos US$ 50.000 entre 2022 y 2025 (datos abiertos OCDS de ARCE), con alguna adjudicación desde 2024. La industria sale de lo que venden al Estado (familia, subfamilia y clase del catálogo SICE, tabla catálogo → industria) y se ordenan primero las que tienen web y luego por cuántos organismos distintos les compran. Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí. Cada empresa llega con su RUT, su razón social del RUPE y, cuando se conoce, su web.',
    limitations: [
      'Sólo empresas que venden al Estado: las que no tienen adjudicaciones no aparecen.',
      'ARCE no publica correo ni web de sus proveedores: sólo 567 de 2.315 llevan web (MIEM, MSP o comprobada por su nombre); el resto va a Descartadas y depende del rescate.',
      'La industria sale de lo que venden al Estado: «otros servicios», «otros materiales», viáticos y tasas no se proponen; seguros y finanzas casi no aparecen.',
      'Uruguay no publica tamaño por empresa: el monto adjudicado ordena por relevancia, no decide el tamaño.',
      'Snapshot estático — requiere recarga para sumar adjudicaciones nuevas.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos: sólo el dominio corporativo.',
    ],
  },
  {
    key: 'uy_public_entities',
    name: 'Entidades públicas de Uruguay (UAIP + intendencias, RUT del RUPE) — capa gratuita de Gobierno',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-UY-CLOSE-1: CARGADO y verificado en Prod el 13-10-2026 (autorizado por la dueña): 108 entidades (107 con web oficial, 55 con RUT del RUPE): ministerios, entes autónomos y servicios descentralizados (UTE, ANTEL, OSE, ANCAP, BPS, BROU, ASSE…), UdelaR, ANEP, UTEC, personas públicas no estatales (LATU, INIA, Ceibal…) y las 19 intendencias. SOURCES-UY-PUBLIC-ENTITY-SIZE-1 (13-10, dueña «adelante»): 59 de las 108 llevan a la ficha sus funcionarios según la ONSC (vínculos con el Estado, corte 31-12-2020) como tamaño oficial, igual que la dotación del INDEC en Argentina; RECARGADO y verificado en Prod el 13-10-2026 (autorizado). Recarga: --onsc=<evolucin-de-vnculos-con-el-estado-.csv> --apply --confirm --only=public. Carga: referentes_ta-tp_v2023.csv de la UAIP (catalogodatos.gub.uy, «uaip-responsables_transparencia_uaip») y scripts/source-catalog/run-uy-sources-etl.ts --referentes=… --apply --confirm --only=public.',
    countryCodes: ['UY'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://catalogodatos.gub.uy/dataset/uaip-responsables_transparencia_uaip',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita de Gobierno de Uruguay: los organismos que publican referentes de transparencia en la UAIP (un ministerio o ente por inciso; intendencias, juntas y personas públicas no estatales por unidad) más las 19 intendencias, con la web de su dominio institucional (sólo si la dirección los nombra: sigla, iniciales o una palabra distintiva) y su RUT cuando el RUPE lo tiene por su nombre o su sigla oficial.',
    limitations: [
      'Los municipios (tercer nivel de gobierno) no entran salvo los que publican referente con web propia.',
      'Muchos organismos no se inscribieron en el RUPE: llegan sólo con su web.',
      'Las juntas departamentales que sólo publican correos gratuitos quedan fuera.',
      'Tamaño oficial sólo para ministerios, entes, intendencias y organismos únicos de su inciso (59 de 108): funcionarios de la ONSC al 31-12-2020. Juntas, municipios, personas públicas no estatales y organismos creados después (Ministerio de Ambiente) quedan sin tamaño.',
    ],
    riskNotes: [
      'De la lista de la UAIP sólo se usa el dominio institucional; nunca el nombre, el teléfono ni el correo del referente.',
      'El RUT nunca sale de una sigla libre: «MEF S.R.L.» no es el Ministerio de Economía.',
    ],
  },

  // ── Estados Unidos ──────────────────────────────────────────────────────────
  {
    key: 'us_sec_edgar_registry',
    name: 'SEC EDGAR — EIN por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'Unas 6.124 empresas operativas con EIN, código SIC y presentación ante la SEC en los dos últimos años cargadas. Es la primera fuente de EIN por nombre en cada corrida del Agente 1.',
    countryCodes: ['US'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.sec.gov/edgar',
    automationLevel: 'high',
    recommendedUse:
      'Empresas operativas registradas en SEC EDGAR con EIN, código SIC y alguna presentación en los dos últimos años (unas 6.124). Es la primera fuente de Estados Unidos para completar el EIN por nombre en cada corrida del Agente 1; si no da un EIN seguro, sigue la carga del IRS (organizaciones sin ánimo de lucro). EIN seguro sólo cuando exactamente un EIN tiene ese mismo núcleo de nombre; los homónimos quedan como señal y los nombres genéricos nunca se buscan.',
    limitations: [
      'Sólo empresas que presentan ante la SEC: la mayoría de las empresas privadas no aparece.',
      'El EIN no tiene dígito verificador: un error de transcripción no se detecta.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
      'Snapshot estático — requiere recarga para reflejar nuevas presentaciones.',
    ],
    riskNotes: [
      'Un nombre repetido o genérico no da un EIN seguro; queda como señal.',
    ],
  },
  {
    key: 'us_irs_eo_registry',
    name: 'IRS Exempt Organizations (BMF) — EIN por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      '65.204 organizaciones sin ánimo de lucro con ingresos o recaudación de US$5 millones o más refrescadas el 14-10-2026 (65.605 filas en Prod: 401 viejas sin refrescar). Segunda fuente de EIN por nombre en cada corrida, después de la SEC.',
    countryCodes: ['US'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.irs.gov/charities-non-profits/exempt-organizations-business-master-file-extract-eo-bmf',
    automationLevel: 'high',
    recommendedUse:
      'Archivo maestro de organizaciones exentas del IRS (Exempt Organizations BMF): 65.044 organizaciones sin ánimo de lucro —universidades, hospitales, fundaciones— con ingresos o recaudación de US$5 millones o más. Es la segunda fuente de Estados Unidos para completar el EIN por nombre en cada corrida del Agente 1, después de la SEC. EIN seguro sólo cuando exactamente un EIN tiene ese mismo núcleo de nombre; los homónimos quedan como señal y los nombres genéricos nunca se buscan.',
    limitations: [
      'SOURCES-US-SIZE-990-1: lleva los empleados oficiales del Formulario 990 (extracto 2024) en 43.812 de 65.204 organizaciones; llegan a la ficha por el filtro de tamaño de siempre.',
      'Sólo organizaciones sin ánimo de lucro grandes (US$5 millones o más): no cubre empresas con fines de lucro.',
      'El EIN no tiene dígito verificador: un error de transcripción no se detecta.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas.',
    ],
    riskNotes: [
      'Un nombre repetido o genérico no da un EIN seguro; queda como señal.',
    ],
  },
  {
    key: 'us_free_directory',
    name: 'IRS EO BMF + SEC EDGAR — capa gratuita por industria de Estados Unidos',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-US-CLOSE-1: CARGADO y verificado en Prod el 14-10-2026 (carga autorizada por la dueña): 14.206 filas — 11.456 organizaciones del IRS con ingresos ≥ US$ 25 M, 1.922 cotizadas de la SEC «Large accelerated» o «Accelerated» y 828 universidades y colegios de IPEDS con 5.000+ estudiantes; 5.967 marcadas como grandes; 5.979 con web (IPEDS o SAM.gov por nombre + estado). 1.ª corrida EE. UU. × Salud (lote 35d843ae, 14-10): 10/10 gratis con EIN y web, US$ 0. SOURCES-US-GOV-ORDER-1: las universidades públicas entran en el orden de Gobierno A-D. Tabla NTEE/SIC → industria y cortes aprobados por la dueña el 14-10-2026. Carga: scripts/source-catalog/run-us-free-directory-etl.ts --irs-dir=… --sec-dir=… --ipeds-file=… --sam-file=… --apply.',
    countryCodes: ['US'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.irs.gov/charities-non-profits/exempt-organizations-business-master-file-extract-eo-bmf',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita de Estados Unidos por industria: organizaciones sin ánimo de lucro del IRS con ingresos de US$ 25 millones o más (hospitales, servicios humanos, cooperativas eléctricas), clasificadas por su código NTEE; empresas cotizadas de la SEC con capitalización flotante de US$ 75 millones o más, clasificadas por su código SIC; y universidades y colegios de IPEDS con 5.000 estudiantes o más (públicos en Gobierno, privados en Servicios). Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí, primero las más grandes. Cada organización llega con su EIN, su razón social oficial y, en 42 de cada 100, su web (IPEDS o SAM.gov).',
    limitations: [
      'Ni el IRS ni la SEC publican la web: sólo 5.979 de 14.206 la traen (IPEDS o SAM.gov por nombre + estado); las demás van a Descartadas y dependen del rescate con Claude.',
      'Las empresas privadas con fines de lucro que no cotizan no aparecen: no hay registro público gratuito con su EIN.',
      'Empleados oficiales (Formulario 990 del IRS, SOURCES-US-SIZE-990-1) sólo para las organizaciones sin ánimo de lucro que lo presentan: 9.747 de 14.206. Las cotizadas de la SEC y las universidades públicas quedan con «grande» (emisor «Large accelerated» o 10.000+ estudiantes), que nunca decide solo.',
      'Fundaciones, arte, religión, sindicatos, clubes y fideicomisos de salud de empleados no se proponen; no hay industria de Gobierno.',
      'Snapshot estático — requiere recarga para reflejar altas y bajas.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos.',
    ],
  },
  {
    key: 'us_public_entities',
    name: 'Dominios .gov de CISA + población del Censo 2024 — capa gratuita de Gobierno de Estados Unidos',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-US-CLOSE-1: CARGADO y verificado en Prod el 14-10-2026 (carga autorizada por la dueña): 1.829 entidades con web .gov — 268 agencias federales, 436 gobiernos estatales y sus agencias, 512 condados y 613 ciudades de 50.000 habitantes o más. 1.ª corrida EE. UU. × Gobierno (lote 550038e2, 14-10): 10/10 gratis con web, US$ 0, pero en orden alfabético (comisiones federales chicas primero) ⇒ SOURCES-US-GOV-ORDER-1 (orden aprobado por la dueña el 14-10-2026): A = federales con presupuesto ≥ US$ 10.000 M (USAspending), gobiernos estatales principales, locales de 1 M+ habitantes y universidades públicas de 20.000+; B, C y D por presupuesto, población o estudiantes; comités y juntas federales al final. 2.ª corrida EE. UU. × Gobierno (lote e7d63b48, 14-10): orden correcto, 10/10 gratis, pero 2 webs de un programa (reproductivehealthservices.gov para HHS, disasterhousing.gov para HUD) ⇒ SOURCES-US-GOV-WEB-PICK-1: la web principal se elige por calidad (nombre exacto o sigla > todas las palabras > una palabra) también entre los dominios de las subunidades y de la oficina electoral (hhs.gov, texas.gov, kingcounty.gov), y un solo gobierno principal por estado y una fila por condado o ciudad (dry-run: 1.803 entidades). Carga: scripts/source-catalog/run-us-public-entities-etl.ts --dotgov-file=current-full.csv --census-file=sub-est2024.csv --usaspending-file=toptier_agencies.json --apply.',
    countryCodes: ['US'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://github.com/cisagov/dotgov-data',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita de Gobierno de Estados Unidos: agencias federales, gobiernos estatales y sus agencias, y condados y ciudades de 50.000 habitantes o más (estimación del Censo de 2024), cada una con su web .gov oficial. Las universidades públicas llegan por IPEDS en la capa gratuita por industria. Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí, primero las más grandes: departamentos federales por presupuesto (USAspending), estados por población, condados y ciudades por habitantes; los comités y juntas federales al final.',
    limitations: [
      'Sin EIN: la entidad se identifica por su web .gov.',
      'Sólo entidades con un dominio .gov que lleve su nombre o su sigla: las que usan otro dominio (.mil, .us, .org) no aparecen.',
      'El tamaño de condados y ciudades es su población, no sus empleados; distritos especiales, escolares, tribus y juntas electorales no se proponen.',
      'Snapshot estático — requiere recarga para reflejar dominios nuevos.',
    ],
    riskNotes: [
      'De la lista de CISA sólo se usa el dominio, el tipo, la organización, la ciudad y el estado; nunca el correo de contacto de seguridad.',
      'Las entidades que propone pasan a revisión humana; no se crean cuentas automáticamente.',
    ],
  },

  // ── España ──────────────────────────────────────────────────────────────────
  {
    key: 'es_placsp_registry',
    name: 'Plataforma de Contratación del Sector Público — NIF por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-ES-CLOSE-1: RECARGADO y verificado en Prod el 13/14-10-2026 (autorizado por la dueña) con el núcleo nuevo (formas por estructura: S.M.E., SOCIMI, S.Coop. y sus variantes autonómicas, «S.A. de Seguros»…): 80.037 sociedades con NIF (79.541 con nombre único; antes 22.705) — licitaciones de junio a septiembre, contratos menores y plataformas autonómicas de enero a septiembre de 2026; 622 filas viejas de UTE o de varias sociedades juntas borradas. Recarga: scripts/source-catalog/extract-es-sources.py y run-es-sources-etl.ts --existing=<volcado> --apply --only=placsp-registry --prune-stale y luego --only=alias (25.264 alias).',
    countryCodes: ['ES'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://contrataciondelestado.es/',
    automationLevel: 'high',
    recommendedUse:
      'Sociedades adjudicatarias de la Plataforma de Contratación del Sector Público (licitaciones, contratos menores y plataformas autonómicas agregadas) con NIF de sociedad válido. España no publica el NIF de las empresas en ningún registro abierto, así que esta es la vía principal. En cada corrida del Agente 1 completa el NIF por nombre de empresa, junto con es_official_nif_registry y los alias (es_nif_name_alias): prueba variantes del nombre (con y sin «España»), un nombre de una sola palabra sólo vale si la web lo confirma, y los homónimos quedan como señal.',
    limitations: [
      'Sólo cubre empresas que ganaron contratos públicos: las demás no aparecen.',
      'Carga de un periodo corto (licitaciones de junio a septiembre y contratos menores de enero a septiembre de 2026).',
      'España no publica el NIF de las empresas en ningún registro abierto.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
    ],
    riskNotes: [
      'Un nombre repetido o genérico no da un NIF seguro; queda como señal.',
    ],
  },
  {
    key: 'es_official_nif_registry',
    name: 'Ayudas de Estado (BDNS), INVENTE y Banco de España — NIF por nombre',
    sellupUse: 'legal_validation',
    aiFlowStatus: 'connected_identity_in_run',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-ES-CLOSE-1: CARGADO y verificado en Prod el 14-10-2026 (autorizado por la dueña): 167.881 sociedades con NIF (167.034 con nombre único) de las ayudas de Estado de la BDNS 2024-2025, de INVENTE (3.781 entes, 413 con plantilla) y del Banco de España; 7.647 marcadas «GRAN EMPRESA» (la retribución específica de renovables no marca: sociedades de una sola planta). Carga: scripts/source-catalog/extract-es-sources.py y run-es-sources-etl.ts --apply --only=official-registry.',
    countryCodes: ['ES'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.infosubvenciones.es/bdnstrans/GE/es/index',
    automationLevel: 'high',
    recommendedUse:
      'NIF por nombre de las sociedades que no ganan contratos públicos: beneficiarias de ayudas de Estado de la Base de Datos Nacional de Subvenciones (Origen de los datos: Intervención General de la Administración del Estado), entes del Inventario de Entes del Sector Público (INVENTE, Hacienda) y bancos y financieras del registro del Banco de España. Trae el tamaño cuando lo hay: la plantilla de INVENTE (número exacto) o «GRAN EMPRESA» de la BDNS (tramo «grande» que queda en la ficha y no decide solo).',
    limitations: [
      'La BDNS sólo publica cada ayuda cuatro años: empresas sin ayudas recientes no aparecen.',
      '«GRAN EMPRESA» la declara el órgano que concede: a veces la misma empresa sale como PYME en otra ayuda.',
      'Las cabeceras de grupo (Inditex, Ferrovial, ACS…) rara vez aparecen: piden ayudas y ganan contratos sus filiales.',
      'Sin coincidencias aproximadas: el núcleo del nombre debe coincidir exactamente.',
    ],
    riskNotes: [
      'Sólo personas jurídicas: los beneficiarios personas físicas vienen enmascarados y nunca se cargan.',
      'Un nombre repetido o genérico no da un NIF seguro; queda como señal.',
    ],
  },
  {
    key: 'es_free_directory',
    name: 'Empresas con NIF de fuentes oficiales de España — capa gratuita por industria',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-ES-CLOSE-1 + RANKING-1 + WEBS-1 + WEBS-PRECISION-1: RECARGADO y verificado en Prod el 14-10-2026 (autorizado por la dueña): 12.889 sociedades (1.049 con web: 648 publicadas por la fuente y 401 halladas por su nombre y comprobadas con su propia página; 6.218 «GRAN EMPRESA»): construcción 2.128, servicios 1.857, industria 1.526, salud 1.280, transporte 1.244, retail 1.181, energía 1.177, agro 777, tecnología 711, finanzas 437, consumo 435 y gobierno 136. Orden (SOURCES-ES-WEB-FIRST-1): primero SIEMPRE las que traen web; dentro, «gran empresa» y bancos, luego adjudicatarias y entes de INVENTE de 200+ mezclados por fuerza; la actividad de la BDNS cuenta un voto por programa y sólo vale con MÁS de la mitad; sin NIF de no residente. Webs: scripts/source-catalog/discover-es-company-webs.mts (las 200 primeras de cada industria, sólo la portada; --recheck= vuelve a comprobar con las reglas de hoy) y luego run-es-sources-etl.ts --web-map=… --apply --only=directory --prune-stale.',
    countryCodes: ['ES'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'official_registry',
    url: 'https://www.pap.hacienda.gob.es/invente2/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita española por industria (tablas aprobadas por la dueña el 13-10-2026): entes públicos empresariales de INVENTE (CNAE, plantilla y web), bancos y financieras del Banco de España (web), sociedades marcadas «GRAN EMPRESA» en las ayudas de Estado de la BDNS (CNAE, con la misma tabla por división aprobada para Argentina más la letra de sección) y adjudicatarias de la Plataforma de Contratación con 1 millón de euros o más adjudicado (por la división CPV que más contratos les da). Antes de pagar a Apollo o Lusha, el Agente 1 propone de aquí. Cada empresa llega con su NIF, su razón social y, si la fuente la publica, su web.',
    limitations: [
      'La mayoría no trae web en la fuente: 401 se hallaron por su nombre y su propia página (la marca sólo con el NIF u otra palabra de la razón social en la página); las demás van a Descartadas y dependen del rescate.',
      'La industria de una adjudicataria sale de lo que vende al Estado, no de su actividad registrada.',
      'Hoteles, I+D, educación y la sección C (industria) del CNAE no se proponen por actividad.',
      'Snapshot estático — requiere recarga para sumar meses nuevos.',
    ],
    riskNotes: [
      'Las empresas que propone pasan a revisión humana; no se crean cuentas automáticamente.',
      'No se guardan teléfonos, nombres de contacto ni correos: sólo el dominio corporativo.',
    ],
  },
  {
    key: 'es_public_entities',
    name: 'Entidades públicas de España con NIF y web — capa gratuita de Gobierno',
    sellupUse: 'enrichment',
    aiFlowStatus: 'connected_free_discovery',
    connectionMode: 'read_only_snapshot',
    nextAction:
      'SOURCES-ES-CLOSE-1 + SOURCES-ES-RANKING-1: RECARGADO y verificado en Prod el 14-10-2026 (autorizado por la dueña): 3.618 entidades con NIF y web propia (141 del Estado, 188 autonómicas, 33 universidades u hospitales, 23 diputaciones y cabildos, 2.772 ayuntamientos y 461 otros organismos, entre ellos las mutuas colaboradoras); fuera 2.981 sin web que las nombre y 291 con web compartida. Van por delante de cualquier empresa en Gobierno; entre iguales, la que más contrata. Carga: scripts/source-catalog/run-es-sources-etl.ts --apply --only=public --prune-stale.',
    countryCodes: ['ES'],
    sectors: [],
    priority: 'P1',
    operationalStatus: 'operational_verified',
    type: 'procurement',
    url: 'https://contrataciondelestado.es/',
    automationLevel: 'high',
    recommendedUse:
      'Capa gratuita de Gobierno de España: los órganos de contratación de la Plataforma de Contratación con NIF de entidad pública (P, Q o S: ayuntamientos, diputaciones, ministerios, consejerías, universidades, organismos) y los entes públicos de INVENTE (organismos autónomos, agencias, universidades públicas, entes públicos). Con NIF y la web que publican, que sólo se acepta si su dirección nombra a la entidad; un dominio regional compartido («juntadeandalucia.es», «gva.es») sólo vale con un subdominio que la nombre.',
    limitations: [
      'Muchos ayuntamientos pequeños no publican web (sólo correos gratuitos): quedan fuera.',
      'Los órganos que comparten la web de su consejería o ministerio quedan fuera.',
      'Sin presupuesto por entidad; la plantilla sólo para los entes de INVENTE.',
    ],
    riskNotes: [
      'Del correo de contacto sólo se usa el dominio institucional, nunca la dirección.',
    ],
  },

  // ── Globales / Fallback ─────────────────────────────────────────────────────
  {
    key: 'global_opencorporates',
    name: 'OpenCorporates',
    // SOURCES-CATALOG-COUNTRY-AUDIT-1 (02-10): descartada. Su API para uso
    // comercial es de pago y cada país ya tiene su registro oficial gratuito.
    // Clave y prioridad no cambian: el respaldo global la pide por su clave.
    sellupUse: 'not_for_ai_flow',
    aiFlowStatus: 'manual_only',
    connectionMode: 'not_applicable',
    nextAction:
      'Descartada: la API para uso comercial es de pago, y cada país ya tiene su registro oficial gratuito conectado (número fiscal por nombre). No se conecta.',
    countryCodes: [],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'discarded_paid_or_tos',
    type: 'public_dataset',
    url: 'https://opencorporates.com/',
    automationLevel: 'medium',
    recommendedUse: 'Fallback global para países sin fuente P0. Cubre 130+ jurisdicciones con datos básicos de registro.',
    limitations: ['Cobertura desigual en LatAm', 'API requiere plan de pago para volumen', 'Datos pueden estar desactualizados'],
    riskNotes: [
      'Requiere plan/API de pago para volumen; no usar como fuente automática de discovery sin validación comercial y legal previa.',
    ],
  },
  {
    key: 'global_apollo',
    name: 'Apollo.io',
    // SOURCES-CATALOG-COUNTRY-AUDIT-1 (02-10): Apollo es el proveedor pagado
    // principal del Agente 1. Estado presentacional: clave y prioridad no cambian.
    sellupUse: 'discovery',
    aiFlowStatus: 'connected_paid_provider',
    connectionMode: 'backend_connected',
    nextAction:
      'Conectado: proveedor pagado principal del Agente 1. Entra después del banco de empresas, de la capa gratuita del país (CO, DO, AR, MX) y de Tavily cuando está primero. Su clave vive en las variables de Vercel.',
    countryCodes: [],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'operational_verified',
    type: 'commercial_provider',
    url: 'https://www.apollo.io/',
    automationLevel: 'high',
    recommendedUse:
      'Búsqueda pagada de empresas por país, industria y tamaño, y datos de la empresa (dominio, LinkedIn, empleados). El número fiscal no sale de Apollo: lo completa la fuente oficial de cada país.',
    limitations: [
      'Cobertura débil en algunos países (medido el 02-10: Bolivia × Tecnología trajo 6 empresas, 5 públicas o educativas).',
      'Cada búsqueda y cada empresa completada gastan créditos.',
      'Orden de resultados no estable entre búsquedas (soporte Apollo, 29-09).',
    ],
    riskNotes: ['Gasta créditos: respeta el presupuesto mensual del asistente.'],
  },
  {
    key: 'global_lusha',
    name: 'Lusha',
    // SOURCES-CATALOG-COUNTRY-AUDIT-1 (02-10): Lusha es el respaldo pagado del
    // Agente 1 cuando Apollo no llega al objetivo. Estado presentacional: sigue
    // fuera de recommendedSources (se excluye por su clave).
    sellupUse: 'discovery',
    aiFlowStatus: 'connected_paid_provider',
    connectionMode: 'backend_connected',
    nextAction:
      'Conectado: respaldo pagado del Agente 1 cuando Apollo no llega al objetivo («Busca primero con Apollo; si no alcanza, completa con Lusha»). Su clave vive en las variables de Vercel.',
    countryCodes: [],
    sectors: [],
    priority: 'P2',
    operationalStatus: 'operational_verified',
    type: 'commercial_provider',
    url: 'https://www.lusha.com/',
    automationLevel: 'high',
    recommendedUse:
      'Búsqueda pagada de empresas como respaldo de Apollo. El número fiscal no sale de Lusha: lo completa la fuente oficial de cada país.',
    limitations: [
      'Sin exclusión por API: puede devolver empresas ya vistas (soporte Lusha, 29-09).',
      '1 crédito = 25 resultados.',
      'Los teléfonos y contactos NO se piden desde el Agente 1.',
    ],
    riskNotes: ['Gasta créditos: respeta el presupuesto mensual del asistente.', 'Excluida de recommendedSources.'],
  },
  // AGENT1-SUPPLIER-SEARCH-ALL-1 — compras públicas por país para «Proveedores de una empresa».
  ...PUBLIC_PROCUREMENT_CATALOG_SOURCES,
];
