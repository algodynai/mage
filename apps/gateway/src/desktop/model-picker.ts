import type { Api, Model } from "@earendil-works/pi-ai";

export function freeModel(model: Model<Api>): boolean {
  return /[:-]free$/i.test(model.id);
}

export function pickerModel(model: Model<Api>): boolean {
  return freeModel(model) || (model.id.toLowerCase() !== "free" && Object.values(model.cost).some((cost) => typeof cost === "number" && cost > 0));
}

const price = (model: Model<Api>) => model.cost.input + model.cost.output;

/** The paid models of a provider, cheapest first by catalog input plus output price. Equal prices keep the catalog order. */
export function paidModels(models: readonly Model<Api>[]): Model<Api>[] {
  return models.filter((model) => !freeModel(model) && pickerModel(model)).sort((a, b) => price(a) - price(b));
}

export function createModelReadiness() {
  const ready = new Map<string, { source: string; provider: string; model: string }>();
  const key = (source: string, provider: string, model: string) => JSON.stringify([source, provider, model]);
  return {
    isReady(source: string, provider: string, model: string) { return ready.has(key(source, provider, model)); },
    record(source: string, provider: string, model: string, success: boolean) {
      const id = key(source, provider, model);
      if (success) {
        if (ready.size >= 4096 && !ready.has(id)) ready.delete(ready.keys().next().value!);
        ready.set(id, { source, provider, model });
      } else ready.delete(id);
    },
    clear(source: string, provider?: string) {
      for (const [id, record] of ready) {
        if (record.source === source && (provider === undefined || record.provider === provider)) ready.delete(id);
      }
    },
  };
}

export const modelReadiness = createModelReadiness();
