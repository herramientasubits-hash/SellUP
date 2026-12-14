// FEEDBACK 14-12 (Heber · Grupo Arcor → ARCOR Chile) — al asociar una empresa a un contacto,
// decir de inmediato si quien buscó el contacto podrá aprobarlo. Puro para `node --test`.

export function buildReassignedCompanyMessage(args: {
  companyName: string;
  unchanged: boolean;
  ownerId: string | null;
  ownerName: string | null;
  searcherId: string | null;
  searcherName: string | null;
}): string {
  const base = args.unchanged
    ? `El candidato ya estaba asociado a ${args.companyName}.`
    : `Empresa asociada: ${args.companyName}.`;
  if (args.ownerId && args.searcherId && args.ownerId === args.searcherId) {
    return `${base} Ya se puede aprobar el contacto.`;
  }
  const searcher = args.searcherName ?? 'quien buscó el contacto';
  const whose = args.ownerId
    ? `en SellUp la empresa está a cargo de ${args.ownerName ?? 'otra persona'}, no de ${searcher}`
    : 'la empresa no tiene responsable en SellUp';
  return `${base} Ojo: ${whose}. Para que ${searcher} pueda aprobar el contacto, asígnale la empresa (Empresas › Responsable).`;
}
