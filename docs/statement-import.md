# Importación de estados de cuenta (IA)

Módulo `src/modules/statement-import/`. Analiza un estado de cuenta bancario (PDF o
texto), extrae los movimientos con un modelo y los deja como **borradores editables**
antes de guardarlos como transacciones.

Proveedor por defecto: **Google Gemini** (`gemini-3.5-flash`). También soporta la
API de Responses de OpenAI.

## 1. Configuración

### Gemini (por defecto)

```env
STATEMENT_LLM_PROVIDER=gemini
STATEMENT_LLM_API_KEY=AIza...            # https://aistudio.google.com/app/apikey
STATEMENT_LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta
STATEMENT_LLM_MODEL=gemini-3.5-flash
STATEMENT_LLM_TIMEOUT_MS=120000
STATEMENT_LLM_MAX_OUTPUT_TOKENS=32768
# Opcionales:
# STATEMENT_LLM_TEMPERATURE=0.2
# STATEMENT_LLM_THINKING_LEVEL=low
```

### OpenAI (alternativa)

```env
STATEMENT_LLM_PROVIDER=openai
STATEMENT_LLM_API_KEY=sk-...
STATEMENT_LLM_BASE_URL=https://api.openai.com/v1
STATEMENT_LLM_MODEL=gpt-4.1-mini
STATEMENT_LLM_TIMEOUT_MS=90000
STATEMENT_LLM_MAX_OUTPUT_TOKENS=16000
```

### Selección del proveedor

`STATEMENT_LLM_PROVIDER` acepta `gemini` u `openai`. Si se omite, se infiere así:

1. `STATEMENT_LLM_BASE_URL` contiene `generativelanguage.googleapis.com` → Gemini.
2. La key empieza con `AIza` o `AQ.` → Gemini.
3. En cualquier otro caso → OpenAI.

El adaptador se registra con el token `STATEMENT_EXTRACTION_CLIENT`
(`statement-import.module.ts`). Al arrancar se registra en logs qué proveedor y modelo
se usaron; si falta `STATEMENT_LLM_API_KEY` se emite una advertencia y `parse`
responde `503`.

### Render

En el dashboard del servicio (`capital-flow-api` → Environment) define como secreto:

| Variable | Valor |
|---|---|
| `STATEMENT_LLM_PROVIDER` | `gemini` |
| `STATEMENT_LLM_API_KEY` | key de Google AI Studio (secreto) |
| `STATEMENT_LLM_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta` |
| `STATEMENT_LLM_MODEL` | `gemini-3.5-flash` |

`render.yaml` ya declara el resto con sus valores por defecto. La key **nunca** debe
ir al frontend ni al repositorio.

## 2. Flujo de uso

1. `POST /api/statement-imports/parse` → devuelve `importId`, `header`, `drafts`,
   `rejected` y `checks`.
2. El frontend muestra los borradores y permite corregir categoría, tipo, concepto, etc.
3. `POST /api/statement-imports/:id/commit` → guarda todo en una transacción.
4. `GET /api/statement-imports` / `GET /api/statement-imports/:id` → historial y detalle.

Todas las rutas usan prefijo `/api`, requieren `Authorization: Bearer <token>` y las
respuestas van envueltas por el interceptor global (`{ message, ...data }`).

## 3. Endpoints

### `POST /api/statement-imports/parse`

`multipart/form-data` (recomendado) con `file` (PDF ≤ 15 MB) o JSON con `pdfBase64` /
`text`. Opcionales: `accountId`, `statementAccountId`, `merchantRules`.

```bash
curl -X POST https://<host>/api/statement-imports/parse \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@estado-de-cuenta.pdf" \
  -F "accountId=<uuid>"
```

Respuesta `201`:

```json
{
  "message": "Estado de cuenta analizado exitosamente",
  "importId": "e5f6a7b8-...",
  "status": "parsed",
  "header": {
    "bank": "BBVA MEXICO",
    "currency": "MXN",
    "accountNumberMasked": "**** **** **** 1234",
    "clabe": "012180001234567890",
    "last4": "1234",
    "holderName": "ALAN PEREZ LOPEZ",
    "periodFrom": "2026-11-01",
    "periodTo": "2026-11-30",
    "openingBalance": 15000,
    "closingBalance": 18250.5
  },
  "drafts": [
    {
      "index": 0,
      "transaction": {
        "accountId": "<uuid>",
        "type": "expense",
        "amount": 250,
        "date": "2026-11-05",
        "concept": "COMPRA OXXO REVOLUCION 123",
        "reference": "OP12345",
        "categoryId": "<uuid o null>"
      },
      "source": { "...": "fila original + sugerencia del modelo" },
      "needsReview": false,
      "warnings": [],
      "possibleDuplicate": false
    }
  ],
  "rejected": [],
  "checks": {
    "counts": { "movements": 6, "drafts": 6, "rejected": 0, "needsReview": 0, "possibleDuplicates": 0 },
    "balance": { "isBalanced": true, "delta": 0, "note": "..." },
    "issues": []
  }
}
```

### `POST /api/statement-imports/:id/commit`

Cuerpo opcional: `items` (drafts corregidos por índice), `skipDuplicates` (default
`true`), `skipInvalid` (default `false`).

Respuesta `201`: `{ message, importId, status: "committed", created, transactionIds,
skippedDuplicates, skippedInvalid }`.

### `GET /api/statement-imports`

Query: `pagina` (≥1), `registros` (1–100), `buscar`, `status`
(`parsed|committed|failed`), `accountId`. Respuesta `{ message, data, total }`.

### `GET /api/statement-imports/:id`

Devuelve el resumen + `header`, `drafts`, `checks`, `notes` y
`committedTransactionIds`. Sirve para reabrir un preview sin volver a llamar al modelo.

## 4. Errores frecuentes

| Código | Causa | Solución |
|---|---|---|
| `503` | Falta `STATEMENT_LLM_API_KEY` en el proceso | Definirla en Render y redeploy |
| `502` | Gemini/OpenAI rechazó la petición (key inválida, cuota, modelo inexistente, timeout) | Revisar logs; los mensajes indican el detalle del proveedor |
| `413` | PDF demasiado grande para Gemini (límite inline ~20 MB) | Comprimir o dividir el PDF (~14 MB máx.) |
| `400` | Datos inválidos (cuenta no identificada, `merchantRules`, etc.) | Revisar el mensaje |
| `409` | La importación ya fue confirmada | Crear una nueva importación |
| `404` | `importId` inexistente o de otro usuario | Verificar el id |

## 5. Límites y notas

- Gemini viaja el PDF inline (base64), por eso el límite práctico es ~14 MB de PDF.
- Si la respuesta se trunca (`MAX_TOKENS`), sube `STATEMENT_LLM_MAX_OUTPUT_TOKENS` o
  divide el documento.
- El mapper es determinista y puro: aplica reglas de comercio antes de la IA, valida
  `type` contra `categoryId`, quita `categoryId` en transferencias, redondea a 2
  decimales y detecta duplicados. Cubierto por `pnpm run test`.
- `pnpm run build` + `pnpm run test` son la verificación del proyecto (no hay lint).
