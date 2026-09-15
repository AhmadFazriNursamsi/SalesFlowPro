import crypto from 'crypto';

export interface TraceCheckpoint {
  stage: string;
  timestamp: number;
  durationMs?: number;
  status?: 'SUCCESS' | 'FAILED' | 'SKIPPED';
  metadata?: Record<string, string | number | boolean>;
}

export class RequestTracer {
  public readonly correlationId: string;
  public readonly startTime: number;
  public providerCode?: string;
  public modelName?: string;
  private checkpoints: TraceCheckpoint[] = [];

  constructor(prefix = 'req') {
    this.correlationId = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    this.startTime = Date.now();
    this.checkpoints.push({
      stage: 'ingress',
      timestamp: this.startTime,
      durationMs: 0,
      status: 'SUCCESS'
    });
  }

  public mark(stage: string, status: 'SUCCESS' | 'FAILED' | 'SKIPPED' = 'SUCCESS', metadata?: Record<string, string | number | boolean>) {
    const now = Date.now();
    const prevTimestamp = this.checkpoints.length > 0 ? this.checkpoints[this.checkpoints.length - 1].timestamp : this.startTime;
    const durationMs = now - prevTimestamp;

    const sanitizedMetadata: Record<string, string | number | boolean> = {};
    if (metadata) {
      for (const [k, v] of Object.entries(metadata)) {
        const lower = k.toLowerCase();
        if (lower.includes('key') || lower.includes('secret') || lower.includes('token') || lower.includes('prompt') || lower.includes('password')) {
          continue;
        }
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          sanitizedMetadata[k] = v;
        }
      }
    }

    this.checkpoints.push({
      stage,
      timestamp: now,
      durationMs,
      status,
      metadata: Object.keys(sanitizedMetadata).length > 0 ? sanitizedMetadata : undefined
    });
  }

  public getTotalDurationMs(): number {
    return Date.now() - this.startTime;
  }

  public getSummary() {
    return {
      correlationId: this.correlationId,
      provider: this.providerCode || 'UNKNOWN',
      model: this.modelName || 'UNKNOWN',
      totalDurationMs: this.getTotalDurationMs(),
      stages: this.checkpoints.map(cp => ({
        stage: cp.stage,
        durationMs: cp.durationMs,
        status: cp.status,
        ...(cp.metadata ? { metadata: cp.metadata } : {})
      }))
    };
  }

  public logSummary(level: 'info' | 'warn' | 'error' = 'info') {
    const summary = this.getSummary();
    const stagesStr = summary.stages.map(s => `${s.stage}:${s.durationMs}ms`).join(' -> ');
    const logMsg = `[Trace ${summary.correlationId}] Provider: ${summary.provider} | Model: ${summary.model} | Total: ${summary.totalDurationMs}ms | Flow: [${stagesStr}]`;
    if (level === 'error') {
      console.error(logMsg);
    } else if (level === 'warn') {
      console.warn(logMsg);
    } else {
      console.log(logMsg);
    }
  }
}
