'use client';

import * as React from 'react';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import { ChatQuestionPanel } from '@/components/chat/chat-question-panel';
import {
  EACH_COMPANY_COUNTRY,
  MAX_SEARCH_COUNTRIES,
  searchCountryOptions,
} from '@/modules/contact-enrichment/search-country-core';

interface GroupSearchCountryPanelProps {
  /** Lo elegido: códigos de país y/o `EACH_COMPANY_COUNTRY`. */
  onConfirm: (searchCountries: string[]) => void;
  onBack?: () => void;
  className?: string;
}

const OPTIONS = [
  { value: EACH_COMPANY_COUNTRY, label: 'El país de cada empresa', hint: 'SellUp o HubSpot' },
  ...searchCountryOptions(null, null).map((option) => ({
    value: option.code,
    label: `${getFlagEmoji(option.code)} ${option.name}`,
  })),
];

/**
 * La tarjeta de países al buscar contactos de VARIAS empresas a la vez (lote por HubSpot ID y
 * búsqueda masiva): la misma de una empresa sola, con «El país de cada empresa» ya marcado.
 */
export function GroupSearchCountryPanel({ onConfirm, onBack, className }: GroupSearchCountryPanelProps) {
  const [selected, setSelected] = React.useState<string[]>([EACH_COMPANY_COUNTRY]);
  return (
    <ChatQuestionPanel
      aria-label="Países de la búsqueda"
      title="¿En qué países quieres buscar contactos?"
      description={`Elige hasta ${MAX_SEARCH_COUNTRIES}, para todas las empresas. Su país no cambia.`}
      mode="multiple"
      max={MAX_SEARCH_COUNTRIES}
      options={OPTIONS}
      selected={selected}
      onSelectionChange={setSelected}
      onSubmitSelection={onConfirm}
      submitLabel="Buscar contactos"
      onBack={onBack ?? null}
      filterPlaceholder="Buscar país"
      className={className}
    />
  );
}
