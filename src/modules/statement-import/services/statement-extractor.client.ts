import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface StatementExtractionPdf {
  base64: string;
  fileName: string;
  mimeType: string;
}

export interface StatementExtractionRequest {
  systemPrompt: string;
  userPrompt: string;
  schema: Record<string, unknown>;
  pdf?: StatementExtractionPdf;
  text?: string;
}

/** Adaptador que invoca el modelo con salida estructurada. */
export interface StatementExtractionClient {
  extract(request: StatementExtractionRequest): Promise<unknown>;
}

export const STATEMENT_EXTRACTION_CLIENT = Symbol('STATEMENT_EXTRACTION_CLIENT');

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

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4.1-mini';
const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 16_000;

/**
 * Cliente por defecto: API de Respuestas compatible con OpenAI
 * (`POST {base}/responses`) usando `json_schema` estricto y `input_file`
 * para el PDF. No agrega dependencias: usa `fetch` global de Node.
 *
 * Para otro proveedor, basta con registrar otro provider con el token
 * `STATEMENT_EXTRACTION_CLIENT`.
 */
@Injectable()
export class OpenAiStatementExtractionClient implements StatementExtractionClient {
  private readonly logger = new Logger(OpenAiStatementExtractionClient.name);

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
    const model = this.config.get<string>('STATEMENT_LLM_MODEL') ?? DEFAULT_MODEL;
    const timeoutMs = this.numberConfig('STATEMENT_LLM_TIMEOUT_MS', DEFAULT_TIMEOUT_MS);
    const maxOutputTokens = this.numberConfig('STATEMENT_LLM_MAX_OUTPUT_TOKENS', DEFAULT_MAX_OUTPUT_TOKENS);

    const userContent: Array<Record<string, unknown>> = [
      { type: 'input_text', text: request.userPrompt },
    ];
    if (request.pdf) {
      userContent.push({
        type: 'input_file',
        filename: request.pdf.fileName,
        file_data: `data:${request.pdf.mimeType};base64,${request.pdf.base64}`,
      });
    } else if (request.text) {
      userContent.push({ type: 'input_text', text: `DOCUMENTO (texto extraído):\n${request.text}` });
    }

    const body = {
      model,
      input: [
        { role: 'system', content: [{ type: 'input_text', text: request.systemPrompt }] },
        { role: 'user', content: userContent },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'statement_extraction',
          strict: true,
          schema: request.schema,
        },
      },
      max_output_tokens: maxOutputTokens,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let responseText: string;
    try {
      const response = await fetchImpl(`${baseUrl}/responses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      responseText = await response.text();
      if (!response.ok) {
        this.logger.error(`Proveedor LLM respondió ${response.status}: ${responseText.slice(0, 500)}`);
        throw new BadGatewayException(
          `El proveedor del modelo rechazó la solicitud (HTTP ${response.status}). Revisa STATEMENT_LLM_* en el entorno.`,
        );
      }
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      const aborted = error instanceof Error && error.name === 'AbortError';
      throw new BadGatewayException(
        aborted
          ? `El modelo no respondió en ${timeoutMs} ms (timeout).`
          : 'No se pudo contactar al proveedor del modelo.',
      );
    } finally {
      clearTimeout(timer);
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(responseText) as Record<string, unknown>;
    } catch {
      throw new BadGatewayException('El proveedor del modelo devolvió una respuesta que no es JSON.');
    }

    const outputText = this.extractOutputText(payload);
    if (!outputText) {
      throw new BadGatewayException('El modelo no devolvió contenido estructurado.');
    }

    try {
      return JSON.parse(outputText) as unknown;
    } catch {
      throw new BadGatewayException('El modelo devolvió un JSON inválido para el esquema solicitado.');
    }
  }

  private numberConfig(key: string, fallback: number): number {
    const raw = this.config.get<string>(key);
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  /** La API de Respuestas puede devolver `output_text` o un árbol `output[].content[]`. */
  private extractOutputText(payload: Record<string, unknown>): string | null {
    const direct = payload.output_text;
    if (typeof direct === 'string' && direct.trim()) return direct;

    const output = payload.output;
    if (!Array.isArray(output)) return null;

    const chunks: string[] = [];
    for (const item of output) {
      if (!item || typeof item !== 'object') continue;
      const content = (item as { content?: unknown }).content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        const record = part as { type?: unknown; text?: unknown };
        if (record.type === 'output_text' && typeof record.text === 'string') {
          chunks.push(record.text);
        }
      }
    }
    const joined = chunks.join('\n').trim();
    return joined.length ? joined : null;
  }
}
