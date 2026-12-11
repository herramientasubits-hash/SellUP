// LLAMATON-1 — banner de la ficha: de qué llamatón llegó y qué tenía antes (decisiones 5 y 6).

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { describeLlamatonAccountNotice } from '@/modules/llamaton/llamaton-account-notice';

export function AccountLlamatonNotice({ metadata }: { metadata: unknown }) {
  const notice = describeLlamatonAccountNotice(metadata);
  if (!notice) return null;
  return (
    <Alert variant={notice.pending ? 'warning' : 'info'}>
      <AlertTitle className="text-sm">{notice.title}</AlertTitle>
      {notice.lines.length > 0 && (
        <AlertDescription className="text-xs leading-relaxed">
          {notice.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </AlertDescription>
      )}
    </Alert>
  );
}
