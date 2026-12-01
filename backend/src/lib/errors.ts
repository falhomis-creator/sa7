// T026 — Error replies (contract §1.3 and §7). Every /api error has the same shape:
//   { "error": { "code": "FILE_MISSING", "message": "<Arabic, ready to show>", "details": null } }
// code is stable for the front end; message is what a subscriber may read; details only for
// validation. Internal causes stay in the log, found by the X-Request-Id header.

export const ERRORS = {
  BAD_REQUEST: { status: 400, message: 'طلب غير صالح.' },
  VALIDATION: { status: 422, message: 'تحقق من القيم المدخلة.' },
  NOT_FOUND: { status: 404, message: 'لم نجد هذا العمل.' },
  FILE_MISSING: { status: 409, message: 'هذا العمل غير متاح حالياً.' },
  CONFLICT: { status: 409, message: 'لا يمكن تنفيذ العملية الآن.' },
  RATE_LIMITED: { status: 429, message: 'طلبات كثيرة، حاول بعد قليل.' },
  UNAUTHORIZED: { status: 401, message: 'سجّل الدخول أولاً.' },
  BAD_CREDENTIALS: { status: 401, message: 'اسم المستخدم أو كلمة المرور غير صحيحة.' },
  LOCKED: { status: 423, message: 'الحساب مقفل مؤقتاً، حاول لاحقاً.' },
  FORBIDDEN: { status: 403, message: 'غير مسموح.' },
  NGINX_REJECTED: { status: 422, message: 'رُفض الإعداد ولم يُطبَّق.' },
  MAINTENANCE: { status: 503, message: 'الاستراحة متوقفة مؤقتاً للصيانة.' },
  JELLYFIN_DOWN: { status: 503, message: 'التشغيل متوقف مؤقتاً، حاول بعد دقائق.' },
  NAS_DOWN: { status: 503, message: 'التشغيل متوقف مؤقتاً، حاول بعد دقائق.' },
  INTERNAL: { status: 500, message: 'حدث خطأ، حاول مرة أخرى.' },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERRORS;

export interface ErrorBody {
  error: { code: ErrorCode; message: string; details: unknown };
}

/** Thrown by route handlers; turned into the standard reply by the error handler. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;
  readonly publicMessage: string;
  constructor(code: ErrorCode, o: { message?: string; details?: unknown; status?: number; cause?: unknown } = {}) {
    super(code, { cause: o.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = o.status ?? ERRORS[code].status;
    this.details = o.details ?? null;
    this.publicMessage = o.message ?? ERRORS[code].message;
  }
}

export function errorBody(code: ErrorCode, message?: string, details: unknown = null): ErrorBody {
  return { error: { code, message: message ?? ERRORS[code].message, details } };
}
