/** Sanitized logger: every emitted line passes through secret redaction before reaching orca.log. */
export class SafeLogger {
  private readonly secrets = new Set<string>();

  constructor(private readonly emit: (line: string) => void) {}

  registerSecret(value: string | undefined | null): void {
    if (value && value.length >= 6) {
      this.secrets.add(value);
    }
  }

  sanitize(text: string): string {
    let out = String(text ?? '');
    for (const secret of this.secrets) {
      out = out.split(secret).join('***');
    }
    out = out.replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer ***');
    out = out.replace(/(accessToken|refreshToken|authorization|token)\s*[:=]\s*["']?[^"'\s,}]{8,}/gi, '$1=***');
    return out;
  }

  info(message: string): void {
    this.emit(`[${new Date().toISOString()}] INFO  ${this.sanitize(message)}`);
  }

  warn(message: string): void {
    this.emit(`[${new Date().toISOString()}] WARN  ${this.sanitize(message)}`);
  }

  error(message: string, err?: unknown): void {
    const detail = err instanceof Error ? err.message : err ? String(err) : '';
    this.emit(`[${new Date().toISOString()}] ERROR ${this.sanitize([message, detail].filter(Boolean).join(' | '))}`);
  }

  dispose(): void {
    this.secrets.clear();
  }
}
