import type {
  ProcessingProvenance,
  ProductionJobStatus,
  ProductionProgressEvent,
  ProductionStageKey,
} from '../types';

export type ProgressListener = (event: ProductionProgressEvent) => void;

export class ProductionProgressBus {
  private listeners = new Set<ProgressListener>();
  private history: ProductionProgressEvent[] = [];
  private maxHistory = 150;

  subscribe(listener: ProgressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(input: {
    jobId: string;
    status: ProductionJobStatus;
    stage: ProductionStageKey;
    operation: string;
    assetName?: string;
    completedUnits?: number;
    totalUnits?: number;
    stageProgress?: number;
    provenance?: ProcessingProvenance;
    warning?: string;
  }): ProductionProgressEvent {
    const computedProgress =
      typeof input.stageProgress === 'number'
        ? Math.max(0, Math.min(1, input.stageProgress))
        : typeof input.completedUnits === 'number' &&
            typeof input.totalUnits === 'number' &&
            input.totalUnits > 0
          ? Math.max(0, Math.min(1, input.completedUnits / input.totalUnits))
          : 0;

    const event: ProductionProgressEvent = {
      jobId: input.jobId,
      status: input.status,
      stage: input.stage,
      operation: input.operation,
      assetName: input.assetName,
      completedUnits: input.completedUnits,
      totalUnits: input.totalUnits,
      stageProgress: computedProgress,
      provenance: input.provenance,
      warning: input.warning,
      timestamp: Date.now(),
    };

    this.history.push(event);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }

    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Never break orchestration due to a UI listener error
      }
    }
    return event;
  }

  getHistory(): ProductionProgressEvent[] {
    return [...this.history];
  }

  clear(): void {
    this.history = [];
  }
}

/**
 * Computes honest overall completion fraction across the real stages weighted by
 * typical production work (analysis & render weigh more than metadata parsing).
 */
const STAGE_WEIGHTS: Record<ProductionStageKey, number> = {
  ingesting: 2,
  parsing_brief: 6,
  analyzing_assets: 20,
  understanding_scenes: 14,
  planning_story: 8,
  directing: 5,
  building_edl: 5,
  editing: 12,
  rendering: 16,
  inspecting: 6,
  revising: 4,
  finalizing: 2,
};

export function computeWeightedProgressPercent(
  completedStages: ProductionStageKey[],
  currentStage: ProductionStageKey | null,
  currentStageProgress: number
): number {
  const totalWeight = Object.values(STAGE_WEIGHTS).reduce((a, b) => a + b, 0);
  let doneWeight = 0;
  const doneSet = new Set(completedStages);
  for (const stage of Object.keys(STAGE_WEIGHTS) as ProductionStageKey[]) {
    if (doneSet.has(stage)) {
      doneWeight += STAGE_WEIGHTS[stage];
    } else if (stage === currentStage) {
      doneWeight += STAGE_WEIGHTS[stage] * Math.max(0, Math.min(1, currentStageProgress));
    }
  }
  return Math.round(Math.max(0, Math.min(100, (doneWeight / totalWeight) * 100)));
}
