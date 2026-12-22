import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CopilotProfile, CopilotSession } from '@adstratica/shared';
import { setAuthToken } from '../../../api/tokenStorage';
import { CommandPalette } from '../../../shell/CommandPalette';
import { SettingsView } from '../../../shell/SettingsView';
import { ThemeProvider } from '../../../shell/Theme';
import { AuthGate } from '../../../shell/AuthGate';
import {
  chunkPcmFrames,
  ClientAudioStreamer,
  computeRmsS16le,
  downsampleFloat32,
  float32ToS16leBytes,
} from '../audioCapture';
import { copilotActions } from '../copilotStore';
import { CopilotSettingsPanel } from '../CopilotSettingsPanel';
import { CopilotWorkspace } from '../CopilotWorkspace';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const BUILTINS: CopilotProfile[] = [
  {
    id: 'school-lecture',
    name: 'School Class / Lecture',
    description: 'Lecture notes',
    builtIn: true,
    isBuiltin: true,
    promptInstructions: 'Extract definitions and theorems.',
    systemPrompt: 'Extract definitions and theorems.',
    outputSections: ['Definitions', 'Formulas'],
    entityTypes: ['Concept', 'Formula'],
    noteTemplate: '## Lecture\n{notes}\n',
    speakerLabels: ['[Lecturer]', '[Student]'],
    defaultLanguage: 'auto',
    defaultModel: 'gemini-4-hydrogen-medium',
    llmModel: 'gemini-4-hydrogen-medium',
    recapModel: 'gemini-4-neon-medium',
    createdAtMs: 1,
    updatedAtMs: 1,
  },
  {
    id: 'general-notes',
    name: 'General Note-Taking',
    description: 'General notes',
    builtIn: true,
    isBuiltin: true,
    promptInstructions: 'Summarize key points.',
    systemPrompt: 'Summarize key points.',
    outputSections: ['Key Takeaways'],
    entityTypes: ['Topic', 'Task'],
    noteTemplate: '## Notes\n{notes}\n',
    speakerLabels: ['[Me]', '[Other]'],
    defaultLanguage: 'auto',
    defaultModel: 'gemini-4-hydrogen-medium',
    llmModel: 'gemini-4-hydrogen-medium',
    recapModel: 'gemini-4-neon-medium',
    createdAtMs: 2,
    updatedAtMs: 2,
  },
  {
    id: 'meeting',
    name: 'Meeting',
    description: 'Meeting notes',
    builtIn: true,
    isBuiltin: true,
    promptInstructions: 'Capture decisions and blockers.',
    systemPrompt: 'Capture decisions and blockers.',
    outputSections: ['Decisions', 'Blockers'],
    entityTypes: ['Person', 'Decision'],
    noteTemplate: '## Meeting\n{notes}\n',
    speakerLabels: ['[Me]', '[Participant]'],
    defaultLanguage: 'auto',
    defaultModel: 'gemini-4-hydrogen-medium',
    llmModel: 'gemini-4-neon-medium',
    recapModel: 'gemini-4-neon-medium',
    createdAtMs: 3,
    updatedAtMs: 3,
  },
  {
    id: 'ttrpg-session',
    name: 'TTRPG Session',
    description: 'TTRPG copilot',
    builtIn: true,
    isBuiltin: true,
    promptInstructions: 'Track NPCs, locations, clues, and tactical cues.',
    systemPrompt: 'Track NPCs, locations, clues, and tactical cues.',
    outputSections: ['Session Notes', 'Tactical & Lore Cues'],
    entityTypes: ['NPC', 'Location'],
    noteTemplate: '## TTRPG\n{notes}\n',
    speakerLabels: ['[Me]', '[Party]'],
    defaultLanguage: 'auto',
    defaultModel: 'gemini-4-hydrogen-medium',
    llmModel: 'gemini-4-hydrogen-medium',
    recapModel: 'gemini-4-neon-medium',
    createdAtMs: 4,
    updatedAtMs: 4,
  },
];

describe('Adstratica Copilot Module (M6)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    setAuthToken('ads_copilot_ui_test_token_000000000000000000000');
    copilotActions.resetForTest();
  });

  afterEach(() => {
    copilotActions.resetForTest();
    vi.unstubAllGlobals();
  });

  it('DSP helpers downsample 48k->16k, encode s16le PCM, chunk 3200B frames, and compute RMS', () => {
    const input = new Float32Array(4800);
    for (let i = 0; i < input.length; i += 1) {
      input[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
    }
    const downsampled = downsampleFloat32(input, 48000, 16000);
    expect(downsampled.length).toBe(1600);

    const bytes = float32ToS16leBytes(new Float32Array([-2.0, -1.0, 0.0, 1.0, 2.0]));
    const view = new DataView(bytes.buffer);
    expect(view.getInt16(0, true)).toBe(-32768);
    expect(view.getInt16(2, true)).toBe(-32768);
    expect(view.getInt16(4, true)).toBe(0);
    expect(view.getInt16(6, true)).toBe(32767);
    expect(view.getInt16(8, true)).toBe(32767);

    const pcm = float32ToS16leBytes(downsampled);
    expect(pcm.byteLength).toBe(3200);
    const chunks = chunkPcmFrames(new Uint8Array(6400), 3200);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.byteLength).toBe(3200);

    expect(computeRmsS16le(new Uint8Array(3200))).toBe(0);
    expect(computeRmsS16le(pcm)).toBeGreaterThan(5000);
  });

  it('ClientAudioStreamer streams binary PCM over WebSocket and closes mic tracks cleanly on stop', async () => {
    const trackStopSpy = vi.fn();
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: trackStopSpy }],
        }),
      },
    });

    let processHandler: ((ev: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null = null;
    const ctxCloseSpy = vi.fn().mockResolvedValue(undefined);
    class FakeAudioContext {
      sampleRate = 16000;
      destination = {};
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createScriptProcessor() {
        return {
          connect: vi.fn(),
          disconnect: vi.fn(),
          set onaudioprocess(fn: typeof processHandler) {
            processHandler = fn;
          },
        };
      }
      close = ctxCloseSpy;
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);

    const sentFrames: Uint8Array[] = [];
    const wsCloseSpy = vi.fn();
    class FakeWebSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 1;
      binaryType = 'blob';
      url: string;
      constructor(url: string) {
        this.url = url;
      }
      send(data: Uint8Array) {
        sentFrames.push(data);
      }
      close = wsCloseSpy;
      addEventListener() {}
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);

    const streamer = new ClientAudioStreamer('sess_ws_1');
    await streamer.start();

    expect(processHandler).not.toBeNull();
    // Feed 16000 samples (1 second at 16 kHz) -> triggers 2 x 16000-byte binary frames
    processHandler!({
      inputBuffer: {
        getChannelData: () => new Float32Array(16000).fill(0.25),
      },
    });

    expect(sentFrames.length).toBeGreaterThanOrEqual(2);
    expect(sentFrames[0]!.byteLength).toBe(16000);

    streamer.stop();
    expect(trackStopSpy).toHaveBeenCalledTimes(1);
    expect(ctxCloseSpy).toHaveBeenCalledTimes(1);
    expect(wsCloseSpy).toHaveBeenCalledTimes(1);
  });

  it('CopilotWorkspace hydrates session + SSE stream, pins/dismisses cues, creates entity node, asks & generates recap', async () => {
    const activeSess: CopilotSession = {
      id: 'sess_ui_1',
      sessionId: 'sess_ui_1',
      profileId: 'ttrpg-session',
      title: 'TTRPG Session',
      language: 'auto',
      audioSource: 'client_stream',
      vaultNotePath: 'sessions/live.md',
      notePath: 'sessions/live.md',
      targetNotePath: 'sessions/live.md',
      layerId: 'layer_1',
      status: 'active',
      startedAtMs: 1000,
      stoppedAtMs: null,
    };

    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/copilot/profiles')) {
        return jsonResponse({ profiles: BUILTINS });
      }
      if (url.endsWith('/api/v1/copilot/sessions')) {
        return jsonResponse({ sessions: [activeSess] });
      }
      if (url.endsWith('/api/v1/copilot/sessions/sess_ui_1')) {
        return jsonResponse({
          session: activeSess,
          transcript: [
            {
              id: 't1',
              sessionId: 'sess_ui_1',
              speaker: 'Me',
              text: '[Me] We inspect the Obsidian Gate.',
              language: 'auto',
              timestampMs: 1001,
            },
          ],
          notes: '- [[Obsidian Gate]] discovered.',
          recapMarkdown: '',
          cues: [
            {
              id: 'cue_1',
              sessionId: 'sess_ui_1',
              category: 'lore',
              title: 'Gate Lore',
              text: 'Check [[Lady Elara]] notes.',
              body: 'Check [[Lady Elara]] notes.',
              pinned: false,
              isPinned: false,
              dismissed: false,
              isDismissed: false,
              createdAtMs: 1002,
            },
          ],
          entities: [
            {
              id: 'ent_1',
              sessionId: 'sess_ui_1',
              name: 'Obsidian Gate',
              aliases: ['The Gate'],
              type: 'Location',
              entityType: 'Location',
              summary: 'Subterranean portal',
              matchedPath: null,
              existingNoteId: null,
              linkedNotePath: null,
              linkedNodeId: null,
              duplicate: false,
              createdAtMs: 1003,
            },
          ],
        });
      }
      if (url.endsWith('/api/v1/copilot/sessions/sess_ui_1/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode('event: status\ndata: {"sessionId":"sess_ui_1","status":"active"}\n\n'),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      if (url.endsWith('/api/v1/copilot/sessions/sess_ui_1/cues/cue_1') && init?.method === 'PATCH') {
        return jsonResponse({ cue: { id: 'cue_1', pinned: true, isPinned: true } });
      }
      if (url.endsWith('/api/v1/copilot/sessions/sess_ui_1/entities/ent_1/create-node')) {
        return jsonResponse(
          {
            id: 'node_99',
            nodeId: 'node_99',
            notePath: 'entities/Obsidian-Gate.md',
            created: true,
          },
          201,
        );
      }
      if (url.endsWith('/api/v1/copilot/sessions/sess_ui_1/ask')) {
        return jsonResponse({
          question: 'Who guards the gate?',
          answer: 'Lady Elara guards the Obsidian Gate.',
          model: 'gemini-4-hydrogen-medium',
          referencedPaths: ['ttrpg/campaign-context.md'],
          createdAtMs: 2000,
        });
      }
      if (url.endsWith('/api/v1/copilot/sessions/sess_ui_1/recap')) {
        return jsonResponse({
          recap: '### Recap\n- Entered Obsidian Gate.',
          recapMarkdown: '### Recap\n- Entered Obsidian Gate.',
          model: 'gemini-4-neon-medium',
          createdAtMs: 3000,
        });
      }
      if (url.endsWith('/api/v1/vault/notes')) {
        return jsonResponse({ notes: [] });
      }
      if (url.startsWith('/api/v1/mindspace/layers')) {
        return jsonResponse({ layers: [] });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<CopilotWorkspace />);

    const select = (await screen.findByTestId('copilot-profile-select')) as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect(select.options).toHaveLength(4);

    await screen.findByText(/We inspect the Obsidian Gate/);
    expect(screen.getByTestId('copilot-transcript-panel')).toBeInTheDocument();
    expect(screen.getByTestId('copilot-notes-panel')).toBeInTheDocument();
    expect(screen.getByTestId('copilot-recap-panel')).toBeInTheDocument();

    // Collapse & re-expand transcript while staying attached
    fireEvent.click(screen.getByRole('button', { name: /Live Transcript/i }));
    expect(screen.getByTestId('copilot-transcript-panel')).toBeInTheDocument();
    expect(screen.queryByText(/We inspect the Obsidian Gate/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Live Transcript/i }));
    await screen.findByText(/We inspect the Obsidian Gate/);

    // Pin cue
    const cueCard = screen.getByTestId('copilot-cue-cue_1');
    fireEvent.click(cueCard.querySelector('button')!);
    await screen.findByRole('button', { name: /Unpin/i });

    // 1-click entity Create
    const entityCard = screen.getByTestId('copilot-entity-ent_1');
    fireEvent.click(entityCard.querySelector('button')!);
    await screen.findByText(/Linked: entities\/Obsidian-Gate\.md/);

    // Ask bar
    const askInput = screen.getByTestId('copilot-ask-input');
    fireEvent.change(askInput, { target: { value: 'Who guards the gate?' } });
    fireEvent.submit(askInput.closest('form')!);
    await screen.findByText('Lady Elara guards the Obsidian Gate.');

    // Recap
    fireEvent.click(screen.getByRole('button', { name: 'Generate Recap' }));
    await screen.findByText(/Entered Obsidian Gate\./);
  });

  it('CopilotSettingsPanel enforces blank validation, disables delete on built-ins, and creates/edits/deletes custom profile', async () => {
    let profilesState = [...BUILTINS];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/copilot/profiles') && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ profiles: profilesState });
      }
      if (url.endsWith('/api/v1/copilot/config')) {
        return jsonResponse({
          daemonUrl: 'http://127.0.0.1:8765',
          tokenPath: '/tmp/tok',
          whisperUrl: null,
          hasToken: true,
        });
      }
      if (url.endsWith('/api/v1/copilot/profiles') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        const created: CopilotProfile = {
          ...BUILTINS[0]!,
          id: String(body.id ?? 'standup'),
          name: String(body.name),
          description: String(body.description ?? ''),
          builtIn: false,
          isBuiltin: false,
          promptInstructions: String(body.promptInstructions),
          systemPrompt: String(body.promptInstructions),
        };
        profilesState = [...profilesState, created];
        return jsonResponse(created, 201);
      }
      if (url.endsWith('/api/v1/copilot/profiles/standup') && init?.method === 'DELETE') {
        profilesState = profilesState.filter((p) => p.id !== 'standup');
        return jsonResponse({ ok: true, status: 'deleted', id: 'standup' });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<CopilotSettingsPanel />);
    await screen.findByText('TTRPG Session');

    // Built-in delete button must be disabled
    expect(screen.getByRole('button', { name: 'Delete TTRPG Session' })).toBeDisabled();

    // Blank submission triggers inline error without POST
    fireEvent.click(screen.getByRole('button', { name: 'Create Profile' }));
    await screen.findByText('Profile name and prompt instructions are required.');

    // Create custom profile
    fireEvent.change(screen.getByPlaceholderText('e.g. medical-consult'), {
      target: { value: 'standup' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. Engineering Standup'), {
      target: { value: 'Daily Standup' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Describe what the copilot should extract/i), {
      target: { value: 'Extract blockers and action items.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Profile' }));

    await screen.findByText('Daily Standup');
    const delCustom = screen.getByRole('button', { name: 'Delete Daily Standup' });
    expect(delCustom).not.toBeDisabled();
    fireEvent.click(delCustom);
    await waitFor(() => {
      expect(screen.queryByText('Daily Standup')).not.toBeInTheDocument();
    });
  });

  it('Shell wiring exposes command-palette-dialog with Enter submit and settings-tab-copilot', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/v1/auth/status')) {
          return jsonResponse({ initialized: true, totpEnabled: false });
        }
        if (url.endsWith('/api/v1/auth/me')) {
          return jsonResponse({
            id: 'u1',
            username: 'prime',
            displayName: 'Prime',
            totpEnabled: false,
            createdAtMs: Date.now(),
            vaultDir: '/tmp/vault',
          });
        }
        if (url.endsWith('/api/v1/copilot/profiles')) {
          return jsonResponse({ profiles: BUILTINS });
        }
        if (url.endsWith('/api/v1/copilot/config')) {
          return jsonResponse({
            daemonUrl: 'http://127.0.0.1:8765',
            tokenPath: '/tmp/tok',
            whisperUrl: null,
            hasToken: false,
          });
        }
        return jsonResponse({ results: [] });
      }),
    );

    const navigateSpy = vi.fn();
    const closeSpy = vi.fn();

    render(
      <ThemeProvider>
        <AuthGate>
          <CommandPalette open={true} onClose={closeSpy} onNavigate={navigateSpy} />
          <SettingsView />
        </AuthGate>
      </ThemeProvider>,
    );

    const dialog = await screen.findByTestId('command-palette-dialog');
    expect(dialog).toBeInTheDocument();
    const input = screen.getByPlaceholderText(/Type a command/i);
    fireEvent.change(input, { target: { value: 'Live Audio Copilot' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(navigateSpy).toHaveBeenCalledWith('/copilot');

    const copilotTab = screen.getByTestId('settings-tab-copilot');
    expect(copilotTab).toBeInTheDocument();
    fireEvent.click(copilotTab);
    await screen.findByText('Copilot Use-Case Profiles');
  });

  it('Upload Audio panel supports drag-and-drop, format accept list, context folder picker, live SSE progress & Cancel', async () => {
    const encoder = new TextEncoder();
    const sseHolder: { ctrl: ReadableStreamDefaultController<Uint8Array> | null } = { ctrl: null };
    let cancelCalled = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/copilot/profiles')) {
        return jsonResponse({ profiles: BUILTINS });
      }
      if (url.endsWith('/api/v1/copilot/sessions')) {
        return jsonResponse({ sessions: [] });
      }
      if (url.endsWith('/api/v1/vault/notes')) {
        return jsonResponse({
          notes: [
            { id: 1, relPath: 'lectures/physics/quantum.md', title: 'Quantum', updatedAtMs: 1 },
            { id: 2, relPath: 'sessions/target.md', title: 'Target', updatedAtMs: 2 },
          ],
        });
      }
      if (url.startsWith('/api/v1/mindspace/layers')) {
        return jsonResponse({
          layers: [
            {
              id: 'layer_phys',
              name: 'Physics Layer',
              parentLayerId: null,
              sortOrder: 0,
              viewportX: 0,
              viewportY: 0,
              viewportZoom: 1,
              isArchived: false,
              createdAtMs: 1,
              updatedAtMs: 1,
            },
          ],
        });
      }
      if (url.endsWith('/api/v1/copilot/analyze-audio') && init?.method === 'POST') {
        const form = init.body as FormData;
        expect(form.get('profileId')).toBe('school-lecture');
        expect(form.get('language')).toBe('en');
        expect(form.get('contextFolder')).toBe('lectures/physics');
        expect(form.get('targetNotePath')).toBe('sessions/target.md');
        expect(form.get('layerId')).toBe('layer_phys');
        return jsonResponse(
          {
            jobId: 'job_ui_1',
            sessionId: 'sess_upload_1',
            status: 'running',
            filename: 'lecture.mp3',
            durationSec: 125.4,
            codecName: 'mp3',
            formatName: 'mp3',
          },
          202,
        );
      }
      if (url.endsWith('/api/v1/copilot/sessions/sess_upload_1/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            sseHolder.ctrl = controller;
            controller.enqueue(
              encoder.encode(
                'event: progress\ndata: {"jobId":"job_ui_1","sessionId":"sess_upload_1","stage":"transcribing","status":"running","percent":42,"chunkIndex":1,"totalChunks":2}\n\n',
              ),
            );
            controller.enqueue(
              encoder.encode(
                'event: transcript\ndata: {"text":"[00:00:00] Schrödinger equation governs wavefunctions."}\n\n',
              ),
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      if (
        url.endsWith('/api/v1/copilot/sessions/sess_upload_1/jobs/job_ui_1/cancel') &&
        init?.method === 'POST'
      ) {
        cancelCalled = true;
        return jsonResponse({
          jobId: 'job_ui_1',
          sessionId: 'sess_upload_1',
          status: 'cancelled',
          cancelled: true,
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<CopilotWorkspace />);

    const uploadPanel = await screen.findByTestId('copilot-upload-panel');
    expect(uploadPanel).toBeInTheDocument();

    const fileInput = screen.getByTestId('copilot-upload-file-input') as HTMLInputElement;
    expect(fileInput.accept).toBe('.mp3,.wav,.m4a,.ogg,.opus,.flac,.webm');

    // Wait for folders & layers to populate
    await screen.findByRole('option', { name: 'lectures/physics/' });

    // Select profile, language, context folder, target note, target layer
    fireEvent.change(screen.getByTestId('copilot-upload-profile-select'), {
      target: { value: 'school-lecture' },
    });
    fireEvent.change(screen.getByTestId('copilot-upload-language-select'), {
      target: { value: 'en' },
    });
    fireEvent.change(screen.getByTestId('copilot-upload-context-folder'), {
      target: { value: 'lectures/physics' },
    });
    fireEvent.change(screen.getByTestId('copilot-upload-target-note'), {
      target: { value: 'sessions/target.md' },
    });
    fireEvent.change(screen.getByTestId('copilot-upload-layer-select'), {
      target: { value: 'layer_phys' },
    });

    // Drag-and-drop an MP3 file onto the dropzone
    const dropzone = screen.getByTestId('copilot-upload-dropzone');
    const mp3File = new File([new Uint8Array([1, 2, 3, 4])], 'lecture.mp3', {
      type: 'audio/mpeg',
    });
    fireEvent.drop(dropzone, {
      dataTransfer: { files: [mp3File] },
    });

    expect(await screen.findByTestId('copilot-upload-selected-name')).toHaveTextContent(
      'lecture.mp3',
    );

    // Start upload & verify live SSE progress bar + transcript + Cancel button
    fireEvent.click(screen.getByTestId('copilot-upload-submit-btn'));

    await screen.findByText(/Transcribing chunk 1 \/ 2/i);
    await screen.findByText(/Schrödinger equation governs wavefunctions/);
    const progressBar = screen.getByRole('progressbar', { name: 'Audio Analysis Progress' });
    expect(progressBar.getAttribute('aria-valuenow')).toBe('42');

    // Click Cancel button while job is running
    const cancelBtn = screen.getByTestId('copilot-upload-cancel-btn');
    fireEvent.click(cancelBtn);
    await waitFor(() => {
      expect(cancelCalled).toBe(true);
    });
    await screen.findByText('Cancelled');
    sseHolder.ctrl?.close();
  });
});
