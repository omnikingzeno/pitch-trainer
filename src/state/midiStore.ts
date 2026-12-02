/**
 * One Web MIDI connection for the whole app: connect once, keep it while
 * moving between Ear Training tracks, follow keyboards being plugged in or out.
 */
import { useSyncExternalStore } from 'react';
import { parseMidiMessage } from '../audio/midiInput';

export type MidiStatus = 'off' | 'connecting' | 'on' | 'denied' | 'error';

export interface MidiState {
  supported: boolean;
  status: MidiStatus;
  inputs: string[];
  error: string | null;
}

type NoteListener = (note: number, timeMs: number) => void;

class MidiStore {
  private state: MidiState = {
    supported: typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function',
    status: 'off',
    inputs: [],
    error: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly noteListeners = new Set<NoteListener>();
  private access: MIDIAccess | null = null;

  readonly getSnapshot = (): MidiState => this.state;
  readonly subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  onNote(l: NoteListener): () => void {
    this.noteListeners.add(l);
    return () => this.noteListeners.delete(l);
  }

  async connect(): Promise<void> {
    if (!this.state.supported || this.state.status === 'connecting' || this.state.status === 'on') return;
    this.set({ status: 'connecting', error: null });
    try {
      const access = await navigator.requestMIDIAccess();
      this.access = access;
      access.onstatechange = () => this.bindInputs();
      this.bindInputs();
      this.set({ status: 'on' });
    } catch (err) {
      const denied = err instanceof DOMException && (err.name === 'SecurityError' || err.name === 'NotAllowedError');
      this.set({ status: denied ? 'denied' : 'error', error: err instanceof Error ? err.message : String(err) });
    }
  }

  disconnect(): void {
    if (this.access) {
      this.access.onstatechange = null;
      this.access.inputs.forEach((input) => (input.onmidimessage = null));
    }
    this.access = null;
    this.set({ status: 'off', inputs: [] });
  }

  private bindInputs(): void {
    const names: string[] = [];
    this.access?.inputs.forEach((input) => {
      if (input.state === 'disconnected') return;
      names.push(input.name || 'MIDI input');
      input.onmidimessage = (e: MIDIMessageEvent) => {
        if (!e.data) return;
        const msg = parseMidiMessage(e.data);
        if (msg?.type === 'on') for (const l of this.noteListeners) l(msg.note, e.timeStamp || performance.now());
      };
    });
    this.set({ inputs: names });
  }

  private set(patch: Partial<MidiState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }
}

export const midiStore = new MidiStore();

export function useMidi(): MidiState {
  return useSyncExternalStore(midiStore.subscribe, midiStore.getSnapshot, midiStore.getSnapshot);
}
