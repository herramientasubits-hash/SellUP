'use client';

/**
 * HubSpot en la PÁGINA de una empresa (`/accounts/[id]`) o de un contacto
 * (`/contacts/[id]`), igual que en su ficha lateral
 * (dueña 17-11, FNL Laboratory: la página no traía nada de HubSpot). La página es del
 * servidor: estas piezas leen HubSpot desde el navegador, por la ruta de consulta, y sólo
 * cuando su pestaña está abierta (las pestañas sin abrir no se montan).
 *
 *  - Actividad: notas, llamadas, reuniones, tareas, negocios y «Creado en HubSpot».
 *  - Contactos: los de HubSpot que aún no están en SellUp, con revisar / aprobar / rechazar.
 *  - Resumen: todos sus datos, plegados («Todos los datos en HubSpot»).
 *
 * Sólo lectura en HubSpot; «Aprobar» crea el contacto en SellUp (sin teléfono).
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { hubspotCompanyUrl, hubspotContactUrl } from '@/components/contact-enrichment/hubspot-company-url';
import { AccountHubSpotContactsReview } from '@/components/accounts/account-hubspot-contacts-review';
import { HubSpotActivitySection, useHubSpotActivity } from './hubspot-activity';
import { HubSpotPropertiesDisclosure } from './hubspot-properties-section';
import { useHubSpotPortalId } from './use-hubspot-portal-id';

interface AccountHubSpotProps {
  accountId: string;
  hubspotCompanyId: string;
}

/** «Actividad en HubSpot» de la empresa (pestaña Actividad de la página). */
export function AccountHubSpotActivity({ hubspotCompanyId }: Pick<AccountHubSpotProps, 'hubspotCompanyId'>) {
  const activity = useHubSpotActivity('company', hubspotCompanyId);
  const portalId = useHubSpotPortalId();
  return (
    <HubSpotActivitySection
      state={activity.state}
      onRetry={activity.retry}
      hubspotUrl={hubspotCompanyUrl(hubspotCompanyId, portalId)}
    />
  );
}

/**
 * Contactos de HubSpot que aún no están en SellUp (pestaña Contactos), con revisar / aprobar /
 * rechazar como en «Contactos de otras fuentes» (Bryan 01-12). Es la misma pieza del panel.
 */
export function AccountHubSpotContacts({ accountId, hubspotCompanyId, archived }: AccountHubSpotProps & { archived: boolean }) {
  const router = useRouter();
  return (
    <AccountHubSpotContactsReview
      accountId={accountId}
      hubspotCompanyId={hubspotCompanyId}
      archived={archived}
      onContactsChanged={() => router.refresh()}
      onOpenContact={(contactId) => router.push(`/contacts/${contactId}`)}
    />
  );
}

/** Todos los datos de HubSpot de la empresa, plegados al final del Resumen. */
export function AccountHubSpotData({ hubspotCompanyId }: Pick<AccountHubSpotProps, 'hubspotCompanyId'>) {
  const portalId = useHubSpotPortalId();
  return (
    <HubSpotPropertiesDisclosure
      kind="company"
      hubspotId={hubspotCompanyId}
      hubspotUrl={hubspotCompanyUrl(hubspotCompanyId, portalId)}
    />
  );
}

/** «Actividad en HubSpot» de un contacto (pestaña Actividad de su página). */
export function ContactHubSpotActivity({ hubspotContactId }: { hubspotContactId: string }) {
  const activity = useHubSpotActivity('contact', hubspotContactId);
  const portalId = useHubSpotPortalId();
  return (
    <HubSpotActivitySection
      state={activity.state}
      onRetry={activity.retry}
      hubspotUrl={hubspotContactUrl(hubspotContactId, portalId)}
    />
  );
}

/** Todos los datos de HubSpot de un contacto, plegados al final del Resumen de su página. */
export function ContactHubSpotData({ hubspotContactId }: { hubspotContactId: string }) {
  const portalId = useHubSpotPortalId();
  return (
    <HubSpotPropertiesDisclosure
      kind="contact"
      hubspotId={hubspotContactId}
      hubspotUrl={hubspotContactUrl(hubspotContactId, portalId)}
    />
  );
}
