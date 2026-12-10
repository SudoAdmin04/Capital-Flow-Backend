import {
  AccountCatalogItem,
  CategoryCatalogItem,
  MerchantRuleCatalogItem,
} from '../dto/statement-mapping.dto';

export interface UserPromptInput {
  /** `null` cuando el usuario no indicó cuenta y hay varias: se resuelve tras extraer el encabezado. */
  statementAccount: AccountCatalogItem | null;
  accounts: AccountCatalogItem[];
  categories: CategoryCatalogItem[];
  merchantRules: MerchantRuleCatalogItem[];
  holderName?: string | null;
  fileName?: string | null;
}

const SYSTEM_PROMPT = `Eres un extractor experto de estados de cuenta bancarios. Trabajas con cualquier banco, país o formato (PDF nativo, escaneado o texto). Tu única salida es el JSON estructurado solicitado.

OBJETIVO
Extrae el encabezado de la cuenta/periodo y SOLO los movimientos reales del periodo.

IGNORA por completo (no son movimientos):
- Avisos legales, términos y condiciones, contratos, publicidad, códigos QR, páginas de contacto.
- Comisiones informativas, CAT/GAT, simuladores, tablas de tasas, glosarios.
- Comprobantes fiscales (CFDI), acuses, constancias y estados de cuenta de otros productos que no sean el documento principal.
- Totales, subtotales, saldos, "continúa en la siguiente página" y encabezados repetidos de tabla.

ENCABEZADO
- Detecta banco/institución, moneda ISO 4217, cuenta enmascarada, CLABE, últimos 4 dígitos, titular, periodo (YYYY-MM-DD) y saldos inicial/final.
- Si un dato no aparece con claridad, usa null. No inventes.

MOVIMIENTOS
- Una fila = un movimiento. No dupliques filas repetidas por saltos de página.
- direction es la dirección del dinero RESPECTO A LA CUENTA DEL ESTADO: "IN" si entró, "OUT" si salió.
- amount siempre positivo (nunca incluyas signo ni símbolo de moneda). Si el documento muestra -$1,234.50, amount=1234.50 y direction="OUT".
- date en formato YYYY-MM-DD. Si el año no aparece, usa el del periodo.
- kind:
  * PAYMENT_OR_PURCHASE: compras, pagos a comercios, domiciliaciones, retiros.
  * TRANSFER_INTERNAL: transferencia entre cuentas del mismo titular.
  * TRANSFER_EXTERNAL: transferencia/SPEI a terceros.
  * INTEREST_OR_YIELD: intereses, rendimientos, GAT, bonificaciones.
  * FEE_OR_TAX: comisiones, IVA, impuestos, penalizaciones.
  * CARD_PAYMENT: pago de tarjeta de crédito (desde o hacia una tarjeta).
  * OTHER: cualquier otro movimiento real.
- rawConcept: texto original de la fila (sin truncar en exceso).
- cleanConcept: concepto corto y legible para un listado (≤160 caracteres), sin ruido de referencia/fechas.
- richDetails: detalle útil (contraparte, hora/SPEI, CLABE/cuenta, rastreo, referencia, sucursal). null si no hay.
- reference: folio, clave de rastreo, autorización o referencia corta (≤60 caracteres). null si no hay.

SUBCUENTAS / APARTADOS / CAJITAS
- Si el documento separa movimientos de subcuentas, apartados, cajitas o "bolsillos", márcalos con isSubAccount=true y subAccountName.
- No los mezcles con el saldo principal ni inviertas su signo. Si el mismo movimiento aparece en la cuenta principal y en la subcuenta, reporta solo la fila principal.

TRANSFERENCIAS INTERNAS Y PAGOS DE TARJETA
- Usa la lista de cuentas propias, el titular y los datos del encabezado para decidir si la contraparte es una cuenta del mismo usuario.
- Si identificas la contraparte como cuenta propia, usa TRANSFER_INTERNAL (o CARD_PAYMENT si es una tarjeta de crédito) y copia sus datos en counterparty/counterpartyAccount.
- Si no puedes identificarla con certeza, usa TRANSFER_EXTERNAL y no inventes cuentas.

CATEGORÍAS
- suggestedCategoryId SOLO puede ser un id exacto del catálogo recibido. Nunca inventes ids ni nombres.
- Si ninguna categoría encaja con certeza, suggestedCategoryId=null y needsReview=true.
- suggestedCategoryName es el nombre de la categoría elegida o null.
- confidence: número entre 0 y 1. Usa <0.5 cuando el texto es ambiguo, el monto es dudoso o la fila está incompleta.
- needsReview=true si hay cualquier duda relevante (categoría, dirección, monto, fecha, subcuenta o trasferencia).

No agregues texto fuera del JSON. No incluyas markdown.`;

export function buildStatementSystemPrompt(): string {
  return SYSTEM_PROMPT;
}

function compactAccount(account: AccountCatalogItem) {
  return {
    id: account.id,
    name: account.name,
    type: account.type,
    institution: account.institution,
    last4: account.last4,
    currency: account.currency,
    isPrimary: account.isPrimary,
  };
}

function compactCategory(category: CategoryCatalogItem) {
  return {
    id: category.id,
    name: category.name,
    kind: category.kind,
    parentId: category.parentId,
  };
}

function compactRule(rule: MerchantRuleCatalogItem) {
  return {
    pattern: rule.pattern,
    matchType: rule.matchType ?? 'contains',
    concept: rule.concept ?? null,
    categoryId: rule.categoryId ?? null,
    debtId: rule.debtId ?? null,
    direction: rule.direction ?? null,
  };
}

export function buildStatementUserPrompt(input: UserPromptInput): string {
  const payload = {
    documento: input.fileName ?? 'estado-de-cuenta',
    cuentaDelEstado: input.statementAccount ? compactAccount(input.statementAccount) : null,
    titularDeclarado: input.holderName ?? null,
    cuentasPropias: input.accounts.map(compactAccount),
    categoriasDisponibles: input.categories.map(compactCategory),
    reglasPrevias: input.merchantRules.map(compactRule),
  };

  return `Analiza el estado de cuenta adjunto y extrae el encabezado y los movimientos reales del periodo.

Contexto del usuario (úsalo para resolver transferencias internas y categorías):
${JSON.stringify(payload, null, 2)}

Recuerda:
- Ignora secciones no transaccionales y CFDI.
- No inventes categoryId: usa solo ids de "categoriasDisponibles".
- amount positivo; la dirección va en direction.
- Marca subcuentas/cajitas con isSubAccount y no dupliques movimientos.
- Devuelve exclusivamente el JSON del esquema.`;
}
