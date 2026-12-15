import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  StatementExtractionClient,
  StatementExtractionRequest,
} from './statement-extractor.client';

type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'gemini-3.5-flash';
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 32_768;

/**
 * Gemini acepta `inlineData` dentro de la petición y el límite total es ~20 MB.
 * El PDF viaja en base64 (≈33% más grande), así que se corta antes para dar un
 * error claro en lugar de un 400 opaco del proveedor.
 */
const MAX_INLINE_BASE64_CHARS = 19_000_000;

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

/** Tipos de OpenAPI/JSON Schema → tipos de `responseSchema` de Gemini. */
const GEMINI_TYPES: Record<string, string> = {
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  array: 'ARRAY',
  object: 'OBJECT',
};

/**
 * Llaves que Gemini entiende en `generationConfig.responseSchema`. Cualquier
 * otra (`additionalProperties`, `$schema`, `strict`, ...) provoca un 400
 * "Unknown name ... response_schema", así que se descartan.
 */
const SUPPORTED_SCHEMA_KEYS = new Set([
  'type',
  'format',
  'description',
  'nullable',
  'enum',
  'items',
  'properties',
  'required',
  'propertyOrdering',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
]);

/**
 * Convierte un JSON Schema (modo estricto de OpenAI) al subconjunto OpenAPI 3.0
 * que acepta `responseSchema` de Gemini:
 * - tipos en MAYÚSCULAS (`string` → `STRING`)
 * - uniones `['string', 'null']` → `type: STRING` + `nullable: true`
 * - `additionalProperties`/`strict` se eliminan
 * - se agrega `propertyOrdering` para estabilizar el orden de salida
 */
export function toGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return convertSchemaNode(schema);
}

function convertSchemaNode(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return {};
  const input = node as Record<string, unknown>;
  const output: Record<string, unknown> = {};

  let nullable = input.nullable === true;
  let rawType = input.type;

  // Uniones tipo `['string', 'null']` (patrón de OpenAI en modo estricto).
  if (Array.isArray(rawType)) {
    const nonNull = rawType.filter((item) => String(item).toLowerCase() !== 'null');
    if (nonNull.length !== rawType.length) nullable = true;
    rawType = nonNull.length === 1 ? nonNull[0] : nonNull;
  }

  if (typeof rawType === 'string') {
    const mapped = GEMINI_TYPES[rawType.toLowerCase()];
    if (mapped) output.type = mapped;
  } else if (Array.isArray(rawType) && rawType.length) {
    // Gemini no soporta uniones de tipos: se queda con el primero no nulo.
    const mapped = GEMINI_TYPES[String(rawType[0]).toLowerCase()];
    if (mapped) output.type = mapped;
    nullable = true;
  }

  if (input.format !== undefined) output.format = input.format;
  if (typeof input.description === 'string' && input.description.trim()) {
    output.description = input.description;
  }
  if (Array.isArray(input.enum)) output.enum = input.enum;
  if (input.minItems !== undefined) output.minItems = input.minItems;
  if (input.maxItems !== undefined) output.maxItems = input.maxItems;
  if (input.minimum !== undefined) output.minimum = input.minimum;
  if (input.maximum !== undefined) output.maximum = input.maximum;
  if (nullable) output.nullable = true;

  if (input.items !== undefined) {
    output.items = convertSchemaNode(input.items);
  }

  const properties = input.properties;
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    const converted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
      converted[key] = convertSchemaNode(value);
    }
    output.type = 'OBJECT';
    output.properties = converted;

    const required = Array.isArray(input.required)
      ? input.required.filter((key): key is string => typeof key === 'string' && key in converted)
      : [];
    output.required = required.length ? required : Object.keys(converted);
    output.propertyOrdering = Object.keys(converted);
  }

  // Filtro final: solo llaves que Gemini acepta.
  for (const key of Object.keys(output)) {
    if (!SUPPORTED_SCHEMA_KEYS.has(key)) delete output[key];
  }

  return output;
}

/**
 * Adaptador para la API de Google Gemini (`generateContent`) con salida JSON
 * estructurada (`responseMimeType` + `responseSchema`) y PDF como `inlineData`.
 *
 * Se activa con `STATEMENT_LLM_PROVIDER=gemini` o automáticamente cuando
 * `STATEMENT_LLM_BASE_URL` apunta a `generativelanguage.googleapis.com` o la
 * key empieza con `AIza`/`AQ.` (ver `resolveStatementLlmProvider`).
 *
 * Variables:
 * - `STATEMENT_LLM_API_KEY` (obligatoria): key de Google AI Studio.
 * - `STATEMENT_LLM_MODEL` (default `gemini-3.5-flash`).
 * - `STATEMENT_LLM_BASE_URL` (default `https://generativelanguage.googleapis.com/v1beta`).
 * - `STATEMENT_LLM_TIMEOUT_MS` (default 120000).
 * - `STATEMENT_LLM_MAX_OUTPUT_TOKENS` (default 32768).
 * - `STATEMENT_LLM_TEMPERATURE` (opcional; si se omite se usa la del modelo).
 * - `STATEMENT_LLM_THINKING_LEVEL` (opcional: `low` | `high`).
 */
@Injectable()
export class GeminiStatementExtractionClient implements StatementExtractionClient {
  private readonly logger = new Logger(GeminiStatementExtractionClient.name);

  constructor(private readonly config: ConfigService) {}

  async extract(request: StatementExtractionRequest): Promise<unknown> {
    const apiKey = this.config.get<string>('STATEMENT_LLM_API_KEY')?.trim();
    if (!apiKey) {
      throw new ServiceUnavailableException(
        'Falta STATEMENT_LLM_API_KEY: configura el proveedor del modelo para analizar estados de cuenta.',
      );
    }

    const fetchImpl = (globalThis as unknown as { fetch?: FetchLike }).fetch;
    if (typeof fetchImpl !== 'function') {
      throw new ServiceUnavailableException('El runtime no expone fetch para invocar al modelo.');
    }

    const baseUrl = (this.config.get<string>('STATEMENT_LLM_BASE_URL') ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const model = (this.config.get<string>('STATEMENT_LLM_MODEL') ?? DEFAULT_MODEL)
      .trim()
      .replace(/^models\//, '');
    const timeoutMs = this.numberConfig('STATEMENT_LLM_TIMEOUT_MS', DEFAULT_TIMEOUT_MS, 1_000);
    const maxOutputTokens = this.numberConfig(
      'STATEMENT_LLM_MAX_OUTPUT_TOKENS',
      DEFAULT_MAX_OUTPUT_TOKENS,
      256,
    );
    const temperature = this.optionalNumber('STATEMENT_LLM_TEMPERATURE');
    const thinkingLevel = (this.config.get<string>('STATEMENT_LLM_THINKING_LEVEL') ?? '')
      .trim()
      .toLowerCase();

    const parts: Array<Record<string, unknown>> = [{ text: request.userPrompt }];
    if (request.pdf) {
      const data = request.pdf.base64?.trim();
      if (!data) throw new BadRequestException('El PDF llegó vacío; vuelve a subir el estado de cuenta.');
      if (data.length > MAX_INLINE_BASE64_CHARS) {
        const approxMb = (data.length * 0.75) / (1024 * 1024);
        throw new PayloadTooLargeException(
          `El PDF pesa ~${approxMb.toFixed(1)} MB y Gemini solo acepta ~14 MB por análisis. ` +
            'Comprime o divide el estado de cuenta e inténtalo de nuevo.',
        );
      }
      parts.push({
        inlineData: {
          mimeType: request.pdf.mimeType || 'application/pdf',
          data,
        },
      });
    } else if (request.text) {
      parts.push({ text: `DOCUMENTO (texto extraído):\n${request.text}` });
    }

    const generationConfig: Record<string, unknown> = {
      responseMimeType: 'application/json',
      responseSchema: toGeminiSchema(request.schema),
      maxOutputTokens,
    };
    if (temperature !== null) generationConfig.temperature = temperature;
    if (thinkingLevel === 'low' || thinkingLevel === 'high') {
      generationConfig.thinkingConfig = { thinkingLevel };
    }

    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: request.systemPrompt }] },
      contents: [{ role: 'user', parts }],
      generationConfig,
    });

    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;

    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body,
          signal: controller.signal,
        });
        const responseText = await response.text();

        if (!response.ok) {
          if (RETRYABLE_STATUS.has(response.status) && attempt === 1) {
            this.logger.warn(`Gemini respondió ${response.status}; reintentando una vez.`);
            await this.sleep(1_500);
            continue;
          }
          this.logger.error(`Gemini respondió ${response.status}: ${responseText.slice(0, 800)}`);
          throw this.providerError(response.status, responseText, model);
        }

        return this.parseResponse(responseText);
      } catch (error) {
        if (error instanceof BadGatewayException || error instanceof PayloadTooLargeException) {
          throw error;
        }
        const aborted = error instanceof Error && error.name === 'AbortError';
        lastError = new BadGatewayException(
          aborted
            ? `Gemini no respondió en ${timeoutMs} ms (timeout).`
            : 'No se pudo contactar a la API de Gemini.',
        );
        if (attempt === 1) {
          this.logger.warn(`Fallo al invocar Gemini (${aborted ? 'timeout' : 'red'}); reintentando.`);
          await this.sleep(1_000);
        }
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new BadGatewayException('No se pudo invocar a la API de Gemini.');
  }

  private parseResponse(responseText: string): unknown {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(responseText) as Record<string, unknown>;
    } catch {
      throw new BadGatewayException('Gemini devolvió una respuesta que no es JSON.');
    }

    const feedback = payload.promptFeedback as { blockReason?: unknown } | undefined;
    if (feedback?.blockReason) {
      throw new BadGatewayException(
        `Gemini bloqueó el análisis del documento (${String(feedback.blockReason)}). ` +
          'Revisa que el PDF sea el estado de cuenta correcto.',
      );
    }

    const candidates = payload.candidates;
    const candidate =
      Array.isArray(candidates) && candidates.length
        ? (candidates[0] as Record<string, unknown>)
        : null;
    if (!candidate) {
      throw new BadGatewayException(
        `Gemini no devolvió candidatos: ${responseText.slice(0, 300)}`,
      );
    }

    const finishReason = String(candidate.finishReason ?? '');
    const text = this.extractText(candidate);
    if (!text) {
      if (finishReason === 'MAX_TOKENS') {
        throw new BadGatewayException(
          'La respuesta de Gemini se truncó por límite de tokens. ' +
            'Aumenta STATEMENT_LLM_MAX_OUTPUT_TOKENS o divide el estado de cuenta.',
        );
      }
      throw new BadGatewayException(
        `Gemini no devolvió contenido (finishReason=${finishReason || 'desconocido'}).`,
      );
    }
    if (finishReason === 'MAX_TOKENS') {
      throw new BadGatewayException(
        'La respuesta de Gemini se truncó por límite de tokens (JSON incompleto). ' +
          'Aumenta STATEMENT_LLM_MAX_OUTPUT_TOKENS.',
      );
    }

    this.logUsage(payload.usageMetadata);

    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new BadGatewayException('Gemini devolvió un JSON inválido para el esquema solicitado.');
    }
  }

  /** Junta las partes de texto del candidato, ignorando los "thought summaries". */
  private extractText(candidate: Record<string, unknown>): string | null {
    const content = candidate.content as { parts?: unknown } | undefined;
    const parts = content?.parts;
    if (!Array.isArray(parts)) return null;

    const chunks: string[] = [];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      const record = part as { text?: unknown; thought?: unknown };
      if (record.thought === true) continue;
      if (typeof record.text === 'string' && record.text.trim()) chunks.push(record.text);
    }
    const joined = chunks.join('').trim();
    return joined.length ? joined : null;
  }

  private logUsage(usage: unknown): void {
    if (!usage || typeof usage !== 'object') return;
    const record = usage as Record<string, unknown>;
    this.logger.debug(
      `Gemini tokens: prompt=${record.promptTokenCount ?? '?'} ` +
        `salida=${record.candidatesTokenCount ?? '?'} ` +
        `pensamiento=${record.thoughtsTokenCount ?? '?'}`,
    );
  }

  private providerError(status: number, body: string, model: string): BadGatewayException {
    const detail = this.extractErrorMessage(body);
    switch (status) {
      case 400:
        return new BadGatewayException(
          `Gemini rechazó la solicitud (400): ${detail}. Revisa el esquema y el tamaño del PDF.`,
        );
      case 401:
      case 403:
        return new BadGatewayException(
          `Gemini rechazó la API key (HTTP ${status}): ${detail}. ` +
            'Verifica STATEMENT_LLM_API_KEY (debe ser una key de Google AI Studio).',
        );
      case 404:
        return new BadGatewayException(
          `El modelo "${model}" no está disponible para tu key (404): ${detail}. ` +
            'Ajusta STATEMENT_LLM_MODEL (p. ej. gemini-3.5-flash).',
        );
      case 429:
        return new BadGatewayException(
          `Se agotó la cuota de Gemini (429): ${detail}. Revisa tu plan en Google AI Studio o reintenta más tarde.`,
        );
      default:
        return new BadGatewayException(`Gemini falló (HTTP ${status}): ${detail}.`);
    }
  }

  private extractErrorMessage(body: string): string {
    try {
      const parsed = JSON.parse(body) as { error?: { message?: unknown } };
      const message = parsed.error?.message;
      if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 300);
    } catch {
      // La respuesta no era JSON; se usa el texto crudo.
    }
    return body.trim().slice(0, 300) || 'sin detalle';
  }

  private numberConfig(key: string, fallback: number, min: number): number {
    const value = Number(this.config.get<string>(key));
    return Number.isFinite(value) && value >= min ? value : fallback;
  }

  private optionalNumber(key: string): number | null {
    const raw = this.config.get<string>(key);
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
