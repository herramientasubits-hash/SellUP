'use client';

import * as React from 'react';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import { ChatQuestionPanel } from '@/components/chat/chat-question-panel';
import {
  MAX_SEARCH_COUNTRIES,
  companySearchCountryCodes,
  searchCountryOptions,
} from '@/modules/contact-enrichment/search-country-core';
import type { CompanyCandidate } from '@/modules/contact-enrichment/types';

interface CompanySearchCountryConfirmProps {
  candidate: CompanyCandidate;
  /** Abierta desde la empresa: confirmar lanza la búsqueda de una vez. */
  searchesOnConfirm: boolean;
  /** Los países elegidos; vacío = sin país (sólo si la empresa no tiene uno). */
  onConfirm: (searchCountryCodes: string[]) => void;
  onReset: () => void;
}

/**
 * En qué países se buscan los contactos: la misma tarjeta de «Buscar empresas» con varios países,
 * con el de la empresa (SellUp o HubSpot) ya marcado. No cambia el país de la ficha.
 */
export function CompanySearchCountryConfirm({
  candidate,
  searchesOnConfirm,
  onConfirm,
  onReset,
}: CompanySearchCountryConfirmProps) {
  const companyCodes = companySearchCountryCodes(candidate.countryCode);
  const [selected, setSelected] = React.useState<string[]>(companyCodes);
  const options = searchCountryOptions(candidate.countryCode, candidate.country).map((option) => ({
    value: option.code,
    label: `${getFlagEmoji(option.code)} ${option.name}`,
    ...(companyCodes.includes(option.code) ? { hint: 'País de la empresa' } : {}),
  }));

  return (
    <ChatQuestionPanel
      aria-label="Países de la búsqueda"
      title="¿En qué países quieres buscar contactos?"
      description={`Elige hasta ${MAX_SEARCH_COUNTRIES}. El país de la empresa no cambia.`}
      mode="multiple"
      max={MAX_SEARCH_COUNTRIES}
      options={options}
      selected={selected}
      onSelectionChange={setSelected}
      onSubmitSelection={onConfirm}
      submitLabel={searchesOnConfirm ? 'Buscar contactos' : 'Confirmar empresa'}
      {...(companyCodes.length === 0 ? { onSkip: () => onConfirm([]), skipLabel: 'Cualquier país' } : {})}
      onBack={onReset}
      backLabel={searchesOnConfirm ? 'Cambiar empresa' : 'Volver'}
      filterPlaceholder="Buscar país"
    />
  );
}
