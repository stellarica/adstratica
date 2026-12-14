import { copilotApi } from './api';

export const TARGET_SAMPLE_RATE = 16000;
export const CHUNK_BYTES_100MS = 3200; // 1600 samples * 2 bytes

/**
 * Resample mono Float32 PCM from inputRate to targetRate (16 kHz) via linear interpolation.
 */
export function downsampleFloat32(
  input: Float32Array,
  inputRate: number,
  targetRate = TARGET_SAMPLE_RATE,
): Float32Array {
  if (input.length === 0 || inputRate <= 0 || inputRate === targetRate) {
    return input;
  }
  const ratio = inputRate / targetRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = srcPos - idx0;
    output[i] = input[idx0]! * (1 - frac) + input[idx1]! * frac;
  }
  return output;
}

/**
 * Convert Float32 [-1, 1] samples into little-endian signed 16-bit PCM bytes.
 */
export function float32ToS16leBytes(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, int16)), true);
  }
  return bytes;
}

/**
 * Compute RMS amplitude for s16le PCM bytes (for live mic meter display only).
 */
export function computeRmsS16le(pcmBytes: Uint8Array): number {
  if (pcmBytes.byteLength < 2) return 0;
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
  const count = Math.floor(pcmBytes.byteLength / 2);
  let sumSq = 0;
  for (let i = 0; i < count; i += 1) {
    const s = view.getInt16(i * 2, true);
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / count);
}

/**
 * Split raw PCM byte stream into fixed-size frame chunks (default 3200 bytes = 100ms).
 */
export function chunkPcmFrames(
  bytes: Uint8Array,
  frameBytes = CHUNK_BYTES_100MS,
): Uint8Array[] {
  if (bytes.byteLength === 0) return [];
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += frameBytes) {
    chunks.push(bytes.subarray(offset, Math.min(bytes.byteLength, offset + frameBytes)));
  }
  return chunks;
}

export type MicStreamState = 'idle' | 'requesting' | 'streaming' | 'error';

const WORKLET_PROCESSOR_CODE = `
class AdstraticaPcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor('adstratica-pcm-processor', AdstraticaPcmProcessor);
`;

export class ClientAudioStreamer {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private ws: WebSocket | null = null;
  private workletBlobUrl: string | null = null;
  private pcmRemainder = new Uint8Array(0);
  private stopped = false;

  readonly sessionId: string;
  private readonly onStateChange?: (state: MicStreamState, error?: string) => void;
  private readonly onRms?: (rms: number) => void;

  constructor(
    sessionId: string,
    callbacks?: {
      onStateChange?: (state: MicStreamState, error?: string) => void;
      onRms?: (rms: number) => void;
    },
  ) {
    this.sessionId = sessionId;
    this.onStateChange = callbacks?.onStateChange;
    this.onRms = callbacks?.onRms;
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.onStateChange?.('requesting');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'Microphone capture is unavailable in this browser/context.';
      this.onStateChange?.('error', msg);
      throw new Error(msg);
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AudioCtxCtor({ sampleRate: TARGET_SAMPLE_RATE });
      this.sourceNode = this.audioCtx.createMediaStreamSource(this.stream);

      try {
        this.ws = copilotApi.openAudioWebSocket(this.sessionId);
        this.ws.binaryType = 'arraybuffer';
      } catch {
        this.ws = null;
      }

      const handleFloatSamples = (samples: Float32Array) => {
        if (this.stopped || !this.audioCtx) return;
        const resampled = downsampleFloat32(samples, this.audioCtx.sampleRate, TARGET_SAMPLE_RATE);
        const s16 = float32ToS16leBytes(resampled);
        this.pushPcmBytes(s16);
      };

      const canWorklet =
        typeof AudioWorkletNode !== 'undefined' && Boolean(this.audioCtx.audioWorklet);

      if (canWorklet) {
        try {
          const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
          this.workletBlobUrl = URL.createObjectURL(blob);
          await this.audioCtx.audioWorklet.addModule(this.workletBlobUrl);
          this.workletNode = new AudioWorkletNode(this.audioCtx, 'adstratica-pcm-processor');
          this.workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
            if (ev.data instanceof Float32Array) {
              handleFloatSamples(ev.data);
            }
          };
          this.sourceNode.connect(this.workletNode);
          this.workletNode.connect(this.audioCtx.destination);
          this.onStateChange?.('streaming');
          return;
        } catch {
          // Fall through cleanly to ScriptProcessorNode for older WebViews
        }
      }

      this.scriptNode = this.audioCtx.createScriptProcessor(2048, 1, 1);
      this.scriptNode.onaudioprocess = (ev: AudioProcessingEvent) => {
        const channel = ev.inputBuffer.getChannelData(0);
        handleFloatSamples(channel);
      };
      this.sourceNode.connect(this.scriptNode);
      this.scriptNode.connect(this.audioCtx.destination);
      this.onStateChange?.('streaming');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.stop();
      this.onStateChange?.('error', msg);
      throw err;
    }
  }

  private pushPcmBytes(newBytes: Uint8Array): void {
    const merged = new Uint8Array(this.pcmRemainder.byteLength + newBytes.byteLength);
    merged.set(this.pcmRemainder, 0);
    merged.set(newBytes, this.pcmRemainder.byteLength);

    // Emit 1-second (32000-byte) or 0.5-second (16000-byte) chunks for crisp streaming
    const chunkTarget = 16000;
    let offset = 0;
    while (offset + chunkTarget <= merged.byteLength) {
      const chunk = merged.slice(offset, offset + chunkTarget);
      offset += chunkTarget;
      this.onRms?.(computeRmsS16le(chunk));
      this.transmitChunk(chunk);
    }
    this.pcmRemainder = merged.slice(offset);
  }

  private transmitChunk(chunk: Uint8Array): void {
    const payload = new Uint8Array(chunk.byteLength);
    payload.set(chunk);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(payload);
        return;
      } catch {
        // fallback to HTTP below
      }
    }
    // If WS is still connecting (0), wait briefly or use HTTP POST fallback
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      const wsRef = this.ws;
      wsRef.addEventListener(
        'open',
        () => {
          if (!this.stopped) {
            try {
              wsRef.send(payload);
            } catch {
              void copilotApi.sendAudioHttp(this.sessionId, payload).catch(() => {});
            }
          }
        },
        { once: true },
      );
      return;
    }
    void copilotApi.sendAudioHttp(this.sessionId, payload).catch(() => {});
  }

  stop(): void {
    this.stopped = true;
    if (this.pcmRemainder.byteLength >= 2) {
      this.transmitChunk(this.pcmRemainder);
    }
    this.pcmRemainder = new Uint8Array(0);

    try {
      this.workletNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.scriptNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.workletNode = null;
    this.scriptNode = null;
    this.sourceNode = null;
    this.onRms?.(0);
    this.onStateChange?.('idle');
  }
}
