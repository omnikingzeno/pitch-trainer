declare module 'signalsmith-stretch' {
  export interface StretchSchedule {
    active?: boolean;
    /** Audio-context time of the change; defaults to now. */
    outputTime?: number;
    semitones?: number;
    tonalityHz?: number;
    formantSemitones?: number;
    formantCompensation?: boolean;
  }
  export interface StretchNode extends AudioWorkletNode {
    schedule(change: StretchSchedule): Promise<unknown>;
    /** Delay in seconds when processing live input. */
    latency(): Promise<number>;
  }
  interface CreateStretch {
    (context: BaseAudioContext, options?: AudioWorkletNodeOptions): Promise<StretchNode>;
    /** Where the worklet loads its code from; by default a blob made from this very module's source. */
    moduleUrl?: string;
  }
  const createStretch: CreateStretch;
  export default createStretch;
}
