# Alanube Colombia — Spec técnica (MCP + REST COL v1)

Resumen operativo para `mihistoriadental.com` / doctorSEOlabs Historia Dental.
Fuentes: [E-Providers MCP](https://e-provider-docs.alegra.com/docs/e-providers-mcp), [API FE COL](https://developer.alanube.co/v1.0-COL/llms.txt), autenticación Bearer y catálogo de errores AEP.

## Ambientes y autenticación

| Ambiente | Base URL REST | MCP |
| --- | --- | --- |
| Sandbox | `https://sandbox-api.alegra.com/e-provider/col/v1` | `https://sandbox-mcp.alanube.co/mcp/co` |
| Producción | `https://api.alegra.com/e-provider/col/v1` | (mismo esquema; token de producción) |

**Header obligatorio (REST y MCP):**

```http
Authorization: Bearer <ALANUBE_RESELLER_TOKEN>
Content-Type: application/json
```

El token de reseller/sandbox es un JWT (típicamente RS256) suministrado por Alanube. Nunca loguear el valor completo.

**Header opcional en emisión:** `Idempotency-Key` (UUID v4 canónico). Reuso con body distinto → `422` `IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`. Conflicto en curso → `409`.

Variables locales (ver `.env.example`):

- `ALANUBE_ENV=sandbox`
- `ALANUBE_BASE_URL=https://sandbox-api.alegra.com/e-provider/col/v1`
- `ALANUBE_RESELLER_TOKEN=`
- `ALANUBE_WEBHOOK_SECRET=`
- `ALANUBE_WEBHOOK_HEADER_NAME=x-api-key` (Colombia: header fijo; no hay firma criptográfica)
- `ALANUBE_WEBHOOK_HEADER_VALUE=` (si vacío, usa `ALANUBE_WEBHOOK_SECRET`)
- `ALANUBE_WEBHOOK_URL=` (default producción: `https://www.mihistoriadental.com/api/alanube/webhook`)

## MCP (capa agente)

Once herramientas sobre la misma API COL:

| Capa | Herramientas |
| --- | --- |
| Descubrimiento | `discover_co_endpoint`, `explain_co_endpoint`, `explain_co_field`, `generate_co_request_example` |
| Emisión | `issue_co_invoice`, `get_co_invoice_status`, `issue_co_credit_note`, `get_co_credit_note_status`, `create_co_sandbox_company` |
| Confiabilidad | `validate_co_payload`, `diagnose_co_api_error` |

Config Cursor (sin secretos en git): `.cursor/mcp.json` usa `${ALANUBE_RESELLER_TOKEN}` desde el entorno.

---

## `companies`

| Método | Path | Uso |
| --- | --- | --- |
| `POST` | `/companies` | Alta de empresa emisora |
| `GET` | `/companies` | Listado asociado al token |
| `GET` | `/companies/{id}` | Detalle |
| `PATCH` | `/companies/{id}` | Actualización parcial |

### Campos obligatorios (`POST`)

- `name` (5–450)
- `identification` (NIT sin DV, 3–30)
- `dv` (1 dígito)
- `useAlegraCertificate` (boolean). Si `false`, exigir objeto `certificate`

Relevantes (no siempre required en schema, sí para emitir FE): `identificationType`, `organizationType`, `regimeCode`, `email`, `address`, `economicActivities`, `tradeName`, `taxCode`, `webhooks`, `notificationByEmail`.

### Query (`GET` listado)

- `limit` (1–80, default 50)
- `from` (cursor por id; se ignora si hay `identification`)
- `identification` (NIT sin DV)

### Errores / HTTP frecuentes

| HTTP | Código | Nota |
| --- | --- | --- |
| 200 | — | OK |
| 400 | `AEP1001`–`AEP1013`, `AEP1011` (logo) | Validación / certificado / NIT / webhook URL |
| 403 | `AEP1014` | Compañía inactiva |
| 404 | `AEP1002` | Company not found |
| 500 | — | Error interno |

---

## `acquirer-info`

| Método | Path |
| --- | --- |
| `GET` | `/acquirer-info` |

Consulta datos del adquiriente en DIAN.

### Query obligatorios

- `identificationType` — enum DIAN: `11`, `12`, `13`, `21`, `22`, `31`, `41`, `42`, `47`, `48`, `50`, `91`
- `identificationNumber` — string

### Respuesta 200 (campos útiles)

- Nombre / razón social del adquiriente
- Correo electrónico (si DIAN lo expone)

### Errores

| HTTP | Uso |
| --- | --- |
| 200 | OK |
| 400 | Validación de query |
| 404 | No encontrado |
| 500 | Error interno |

Cuerpo de error típico: arreglo `[{ "code", "message" }]`.

---

## `invoices`

| Método | Path |
| --- | --- |
| `POST` | `/invoices` |
| `GET` | `/invoices` |
| `GET` | `/invoices/{id}` |
| `GET` | `/invoices/{id}/historial` (historial / eventos por CUFE) |

### Body obligatorio (`POST`)

- `documentType` — `01`…`08` (estándar, exportación, mandato, contingencia, etc.)
- `number`
- `resolution` (requeridos: `resolutionNumber`, `minNumber`, `maxNumber`, `startDate`, `endDate`, `technicalKey`; Sandbox: prefijo `SETP` / `18760000001`)
- `company` (al menos `id`; conviene `email` + `address`)
- `customer` (flat COL: `name`, `organizationType`, `identificationType`, `identificationNumber`, …)
- `items[]` (incl. `unitCode`, `subtotal`, `taxAmount`, `taxes[]` con `taxCode` / `taxPercentage`)
- `payments[]` (`paymentForm`, `paymentMethod`)
- `totalAmounts` — campos: `grossTotal`, `taxableTotal`, `taxTotal`, `discountTotal`, `chargeTotal`, `advanceTotal`, `payableTotal`

`GET /invoices/{id}` responde anidado: `{ invoice: {...}, files: {...} }`. El id también puede ir embebido en la URL S3 de `files.xml`.

`files` COL: `xml`, `attachedDocument`, `zip` (enlace firmado, vigencia 60 min; contiene AttachedDocument + PDF). En rechazos suele llegar solo `xml`. `zip` puede venir `null` y se refresca con otro `GET /invoices/{id}`. Conservar `xml_url` persistido. `WAITING_RESPONSE` es intermedio: reconciliar con GET (el servicio Alanube también reconsulta a la DIAN). No reenviar el mismo consecutivo mientras siga en espera.

Opcionales frecuentes: `note[]`, `healthSectorGeneral` (sector salud), `invoicePeriod`, referencias, `Idempotency-Key`.

### Estados de ciclo (`status`)

| Valor | Significado |
| --- | --- |
| `REGISTERED` | Registrado / listo |
| `WAITING_RESPONSE` | Emitido; esperando DIAN (intermitencia) |
| `FAILED` | Falló el envío; reintentar con cuidado |
| `SENT` | Transmitido a DIAN (no implica aceptación legal) |

### Estado legal (`legalStatus`)

| Valor | Significado |
| --- | --- |
| `ACCEPTED` | Autorizado por DIAN |
| `ACCEPTED_WITH_OBSERVATIONS` | Autorizado con advertencias |
| `REJECTED` | Rechazado |

### `governmentResponse`

- `code`: `00` OK, `66` NSU no encontrado, `90` TrackId no encontrado, `99` errores mandatorios
- `message`, `errorMessages[]`

Identificador fiscal: **`cufe`**.

### Errores FE frecuentes

| HTTP | Código | Nota |
| --- | --- | --- |
| 400 | `AEP6008` | Compañía no habilitada FE |
| 400 | `AEP6009`–`AEP6011` | Numeración ya aceptada / en proceso / Regla 90 |
| 400 | `AEP6012`–`AEP6017` | Faltan datos de compañía |
| 400 | `AEP20002`–`AEP20010` | Totales no cuadran |
| 404 | `AEP6001` | Invoice not found |
| 409 / 422 | Idempotencia | Ver header `Idempotency-Key` |

---

## `credit-notes`

| Método | Path |
| --- | --- |
| `POST` | `/credit-notes` |
| `GET` | `/credit-notes` |
| `GET` | `/credit-notes/{id}` |

### Body obligatorio / clave (`POST`)

- `number`
- `conceptCode` (`1`–`6`)
- `company`, `customer`, `items[]`
- `totalAmounts` (misma tolerancia de cuadre que facturas)
- `documentType` opcional: `91` (estándar), `91-22` (sin referencia a factura), `02` (exportación)
- `associatedDocuments[]` (1 factura) — **requerido** si no es `91-22` (`AEP7012` si falta)
- `prefix` opcional

Mismos `status` / `legalStatus` / `governmentResponse` que facturas. Identificador fiscal: **`cude`**.

### Errores NC frecuentes

| HTTP | Código | Nota |
| --- | --- | --- |
| 404 | `AEP7001` | Credit note not found |
| 400 | `AEP7009`–`AEP7011` | Numeración aceptada / en proceso / Regla 90 |
| 400 | `AEP7012` | Falta `associatedDocuments` |
| 409 / 422 | Idempotencia | Igual que invoices |

---

## `webhooks`

No hay un recurso REST independiente `/webhooks`: se configuran **por compañía** en `POST/PATCH /companies` dentro del objeto `webhooks`.

Estructura típica:

```json
{
  "webhooks": {
    "general": {
      "governmentStatusChanged": {
        "url": "https://www.mihistoriadental.com/api/webhooks/alanube",
        "headers": { "x-api-key": "<ALANUBE_WEBHOOK_SECRET>" },
        "status": "active"
      }
    },
    "invoices": {
      "emissionFinished": {
        "url": "https://www.mihistoriadental.com/api/webhooks/alanube/invoices",
        "headers": { "x-api-key": "<ALANUBE_WEBHOOK_SECRET>" },
        "status": "active"
      }
    },
    "creditNotes": {
      "emissionFinished": {
        "url": "https://www.mihistoriadental.com/api/webhooks/alanube/credit-notes",
        "headers": { "x-api-key": "<ALANUBE_WEBHOOK_SECRET>" },
        "status": "active"
      }
    }
  }
}
```

Alanube hace `POST` a la `url` con los `headers` configurados. En Colombia no hay firma criptográfica: el receptor valida el header fijo (`ALANUBE_WEBHOOK_HEADER_NAME`, default `x-api-key`) contra `ALANUBE_WEBHOOK_HEADER_VALUE` o `ALANUBE_WEBHOOK_SECRET`. Endpoint local: `POST /api/alanube/webhook`.

### Eventos relevantes COL

| Evento | Payload clave |
| --- | --- |
| `invoices.emissionFinished` | `invoice.id`, `cufe`, `status`, `legalStatus`, `governmentResponse`, `errors` |
| `creditNotes.emissionFinished` | `creditNote.id`, `cude`, `status`, `legalStatus`, `governmentResponse`, `errors` |
| `general.governmentStatusChanged` | Cambio de habilitación / estado gubernamental de la compañía |

Validación de URL: host público http/https (`AEP1012` si no cumple).

---

## Verificación local (Paso 1)

```bash
node scripts/verify-alanube-sandbox.js
# o
npm run alanube:sandbox
```

El script lee `.env`, normaliza `ALANUBE_BASE_URL` (evita `https://https://`), enmascara el token en logs y llama `GET /companies?limit=1`.

## Referencias

- MCP: https://e-provider-docs.alegra.com/docs/e-providers-mcp
- Autenticación: https://developer.alanube.co/v1.0-COL/docs/autenticaci%C3%B3n
- Respuestas / estados: https://developer.alanube.co/v1.0-COL/docs/respuestas
- Errores: https://developer.alanube.co/v1.0-COL/docs/errores
- Webhooks: https://developer.alanube.co/v1.0-COL/docs/webhooks
