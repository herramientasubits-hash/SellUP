# Prueba en vivo: waterfall de Lusha y Apollo

> Guion para responder las preguntas del § 5 del análisis «Waterfall Lusha/Apollo» (02-12-2026).
> **Gasta créditos reales.** No se corre sin la frase de la dueña:
> **«PRUEBA WATERFALL EN VIVO APROBADA»** (indicando con qué cuenta y quién la ejecuta).
> El resultado se anota en § 6 y luego se resume en `BUDGET_AND_BILLING.md`.

---

## 0. Qué responde esta prueba

| # | Pregunta | Prueba |
|---|----------|--------|
| P1 | ¿El waterfall de la cuenta de Lusha (DataLegion, Techsalerator) se aplica a las llamadas por API? | L1 |
| P2 | ¿Cuánto cobra Lusha de verdad un teléfono por waterfall, y coincide `billing.creditsCharged` con lo que baja el saldo? | L1 |
| P3 | ¿El waterfall que está en el panel de Apollo se aplica a `people/match` **sin** pedirlo? | A1 |
| P4 | ¿Cuánto cobra Apollo un correo con `run_waterfall_email=true` y dónde lo informa? | A2 |
| P5 | (opcional) ¿Cuánto cobra Apollo un teléfono con `run_waterfall_phone=true`? | A3 |

Lo que ya se sabe, para no gastar créditos en confirmarlo:

- **Apollo** (docs de `POST /api/v1/people/match`, leídas el 02-12): los parámetros
  `run_waterfall_email` y `run_waterfall_phone` son booleanos y valen `false` por omisión.
  Si alguno es `true`, hace falta `webhook_url` o `poll_only=true` (las dos juntas dan 400).
  La respuesta inmediata no trae ni correo, ni teléfono, ni créditos: solo `waterfall.status`.
  El costo llega después, en `credits_consumed`. La documentación habla de 1 crédito por correo
  y 8 por móvil, y advierte que algunas fuentes cobran por consulta aunque no encuentren nada.
  **La documentación no aclara si lo configurado en el panel se aplica a la API sin pedirlo:
  eso responde P3.**
- **Lusha**: no hay parámetro por llamada (que sepamos). El panel dice «account-wide».
  SellUp ya lee `billing.creditsCharged` en `/v3/contacts/enrich` con `reveal: ['phones']`.

## 1. Presupuesto máximo de la prueba

Se usan **3 candidatos** como máximo por prueba.

| Prueba | Tope por candidato | Tope total | USD aprox. |
|--------|--------------------|------------|------------|
| L1 Lusha teléfono | 8 (si cae al waterfall) | 24 Lusha | 1,64 |
| A1 Apollo sin waterfall | 1 | 3 Apollo | 0,03 |
| A2 Apollo correo waterfall | 2 | 6 Apollo | 0,05 |
| A3 Apollo teléfono waterfall (opcional) | 8 | 24 Apollo | 0,21 |
| **Total** | | **24 Lusha + hasta 33 Apollo** | **≈ 1,93** |

Tarifas: Lusha USD 0,0682 y Apollo USD 0,00867 por crédito (reporte del 9-nov).

> Estas llamadas van **directo al proveedor, por fuera de SellUp**: no pasan por las reservas
> ni quedan en `provider_usage_logs`. Por eso el registro es el de § 6, hecho a mano. Avisar a
> los líderes antes, porque el saldo de la cuenta baja.

## 2. Preparación (no gasta créditos)

En una terminal propia, **nunca** en un archivo del repositorio:

```bash
export LUSHA_API_KEY='…'   # la clave de la cuenta que se va a probar
export APOLLO_API_KEY='…'  # clave maestra, o con permiso webhook_result_read
```

### 2.1 Elegir candidatos

- **Para L1:** candidatos en los que el teléfono de Lusha **no trajo nada** (en Prod, fila
  `lusha_person_phone_reveal` con `credits_used = 0`). Sirven porque la base propia de Lusha
  no tiene su teléfono, así que si ahora aparece, vino del waterfall. Hace falta el **id de
  contacto de Lusha** del candidato. Ojo: si el reveal anterior fue hace menos de 30 días,
  Lusha puede devolver lo ya revelado sin cobrar. Conviene elegir candidatos con más de 30 días.
- **Para A1 a A3:** personas en las que Apollo `people/match` **no devolvió correo**. Hace falta
  su `id` de Apollo, o nombre, dominio y LinkedIn.

Anotar solo el **id interno** del candidato en § 6. Nunca anotar nombre, correo, teléfono ni
LinkedIn.

### 2.2 Foto del saldo ANTES

```bash
curl -s https://api.lusha.com/v3/account/usage -H "api_key: $LUSHA_API_KEY" | jq '.'
```

```bash
curl -s -X POST https://api.apollo.io/api/v1/usage_stats/credit_usage_stats -H "X-Api-Key: $APOLLO_API_KEY" -H 'Content-Type: application/json' -d '{}' | jq '.'
```

Anotar los créditos usados de cada uno en § 6 («antes»). Ninguna de las dos llamadas gasta
créditos.

> Riesgo: si hay otra gente usando la cuenta al mismo tiempo (la extensión de Lusha, la web de
> Apollo, otros usuarios de SellUp), la diferencia de saldo se contamina. Conviene correr la prueba
> fuera del horario comercial y volver a tomar la foto inmediatamente después de cada llamada.

## 3. Lusha

### L1. Teléfono de un contacto que Lusha no tiene en su base (P1, P2)

Precondición: en el panel de Lusha, **Enable data waterfall = ON** y DataLegion y Techsalerator
prendidas (estado del 02-12).

```bash
curl -s -X POST https://api.lusha.com/v3/contacts/enrich \
  -H "api_key: $LUSHA_API_KEY" -H 'Content-Type: application/json' \
  -d '{"ids":["<ID_CONTACTO_LUSHA>"],"reveal":["phones"]}' \
  | jq '{billing, telefonos: ([.. | objects | (.phoneNumbers? // .phones? // empty) | length] | add)}'
```

El `jq` imprime solo el cobro y **cuántos** teléfonos vinieron, nunca los números.
Si la forma de la respuesta no coincide, revisar con `jq 'paths'` sin imprimir valores.

Volver a tomar la foto del saldo de Lusha (§ 2.2) y anotar:

- `billing.creditsCharged`;
- la diferencia de saldo, comparada con lo anterior;
- si vino teléfono y, si Lusha lo dice, de qué fuente (buscar un campo tipo `source` o
  `provider` con `jq 'paths'`).

Cómo leerlo:

| Resultado | Conclusión |
|-----------|------------|
| Teléfono y cobro de 8 | P1 = sí: el waterfall de la cuenta se aplica a la API. El tope de 5 de SellUp se queda corto (hallazgo B confirmado en vivo) |
| Teléfono y cobro de 5 | Lo encontró Lusha (la base cambió) o el waterfall cobra 5: no concluyente, probar con otro candidato |
| Sin teléfono y cobro de 0 | No hubo resultado en ninguna fuente: no concluyente, probar con otro |
| `creditsCharged` distinto de la diferencia de saldo | No se puede confiar en `creditsCharged`: hace falta un cuadre diario contra `/v3/account/usage` |

Repetir con hasta 3 candidatos. Parar en cuanto haya un caso concluyente.

## 4. Apollo

### A1. `people/match` como lo llama hoy SellUp, sin waterfall (P3)

```bash
curl -s -X POST 'https://api.apollo.io/api/v1/people/match?reveal_personal_emails=true&id=<ID_APOLLO>' \
  -H "X-Api-Key: $APOLLO_API_KEY" -H 'Content-Type: application/json' \
  | jq '{tiene_correo: (.person.email != null), estado_correo: .person.email_status, waterfall}'
```

Foto del saldo de Apollo y anotar la diferencia.

| Resultado | Conclusión |
|-----------|------------|
| La respuesta trae un objeto `waterfall`, o el saldo baja más de 1 | El panel se aplica sin pedirlo: **el hallazgo A pasa de riesgo a error real** |
| Sin `waterfall` y baja 1 (o 0) | El panel **no** se aplica a la API sin el parámetro: SellUp controla cuándo se usa |

### A2. El mismo candidato, con waterfall de correo (P4)

```bash
curl -s -X POST 'https://api.apollo.io/api/v1/people/match?reveal_personal_emails=true&run_waterfall_email=true&poll_only=true&id=<ID_APOLLO>' \
  -H "X-Api-Key: $APOLLO_API_KEY" -H 'Content-Type: application/json' \
  | jq '{waterfall, request_id, request_id_str}'
```

Esperar 1 a 2 minutos y leer el resultado (esta lectura no gasta créditos). Usar el `request_id`
de primer nivel, no el de `phone_enrichment`:

```bash
curl -s https://api.apollo.io/api/v1/webhook_result/<REQUEST_ID> -H "X-Api-Key: $APOLLO_API_KEY" \
  | jq '{status, credits_consumed, records_enriched, email_records_enriched, enrichment_not_found, fuentes: [.. | objects | select(has("vendors")) | .vendors[] | {vendor: (.name // .vendor), status}]}'
```

> Si `webhook_result` responde 404 con `poll_only`, la documentación menciona un endpoint de
> sondeo propio («poll webhook result»). En ese caso, usar ese con `request_id_str`.

Anotar: `credits_consumed`, la fuente que encontró el correo y la diferencia de saldo.

### A3. (Opcional, 8 créditos) Waterfall de teléfono (P5)

Igual que A2, pero con `run_waterfall_phone=true` y sin `run_waterfall_email`. Solo si la dueña
lo pide: el teléfono de Apollo ya se mide con el webhook actual (`reveal_phone_number`).

## 5. Foto del saldo DESPUÉS

Repetir § 2.2 y anotarlo en § 6. Borrar las variables de la terminal:

```bash
unset LUSHA_API_KEY APOLLO_API_KEY
```

## 6. Registro de resultados

Fecha y hora · quién · cuenta Lusha · cuenta Apollo:

| Prueba | Candidato (id interno) | Saldo antes | Saldo después | Cobro informado | ¿Hubo dato? | Fuente | Conclusión |
|--------|------------------------|-------------|---------------|-----------------|-------------|--------|------------|
| L1 | | | | | | | |
| A1 | | | | | | | |
| A2 | | | | | | | |
| A3 | | | | | | | |

## 7. Qué decide cada resultado

| Si… | Entonces |
|-----|----------|
| P1 = sí (Lusha cobra 8 por la API) | Subir a 8 los dos topes de Lusha (`PHONE_REVEAL_WATERFALL_LUSHA_MAX_CREDITS` y `LUSHA_PHONE_FALLBACK_DEFAULT_MAX_CREDITS`; un test exige que coincidan) y avisar a los líderes. Es la «opción B» del análisis, que en la práctica ya está activa |
| `creditsCharged` ≠ diferencia de saldo | Cuadre diario contra `/v3/account/usage`, como alerta |
| P3 = sí (Apollo aplica el panel sin pedirlo) | Corregir el 1 fijo de `person_match` (hallazgo A) antes que cualquier otra cosa |
| P3 = no | El waterfall de correo de Apollo se pide explícitamente (`run_waterfall_email` + `poll_only` o webhook) solo cuando el nivel 1 dejó el correo vacío, y se registra `credits_consumed` |
