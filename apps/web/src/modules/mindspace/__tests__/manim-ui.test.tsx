import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MindspaceNode } from '@adstratica/shared';
import { mindspaceApi } from '../api';
import { CanvasNodeCard } from '../components/CanvasNodeCard';
import { MarkdownLatexRenderer } from '../components/MarkdownLatexRenderer';

describe('Manim CE Frontend Blocks & Nodes (Phase 5)', () => {
  beforeEach(() => {
    vi.spyOn(mindspaceApi, 'getManimStatus').mockResolvedValue({
      available: true,
      manimVersion: 'Manim Community v0.19.0',
      venvPath: '/home/user/.local/share/adstratica/manim-venv',
      missingDeps: [],
      deps: {
        bwrap: true,
        ffmpeg: true,
        pdflatex: true,
        dvisvgm: true,
        cairo: true,
        pango: true,
        manim: true,
      },
      maxConcurrentRenders: 2,
      activeRenders: 0,
      queuedRenders: 0,
      defaultTimeoutMs: 90_000,
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:manim-test-media');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders ```manim fenced blocks in MarkdownLatexRenderer with code toggle, quality/format controls, and explicit Approve & Render', async () => {
    const manimCode = `from manim import *\nclass SineWave(Scene):\n    def construct(self):\n        self.wait(0.2)`;
    const fakeCacheKey = 'a'.repeat(64);
    const renderSpy = vi.spyOn(mindspaceApi, 'renderManim').mockResolvedValue({
      cached: true,
      jobId: null,
      status: 'completed',
      artifact: {
        cacheKey: fakeCacheKey,
        codeHash: 'b'.repeat(64),
        sceneName: 'SineWave',
        quality: 'qm',
        format: 'mp4',
        mimeType: 'video/mp4',
        sizeBytes: 2048,
        posterSizeBytes: 512,
        mediaUrl: `/api/v1/mindspace/manim/media/${fakeCacheKey}`,
        posterUrl: `/api/v1/mindspace/manim/media/${fakeCacheKey}?variant=poster`,
        createdAtMs: Date.now(),
      },
    });
    vi.spyOn(mindspaceApi, 'fetchManimMediaBlob').mockResolvedValue(
      new Blob(['mp4data'], { type: 'video/mp4' }),
    );

    const onUpdateMarkdown = vi.fn();

    render(
      <MarkdownLatexRenderer
        markdown={`# Physics Note\n\n\`\`\`manim\n${manimCode}\n\`\`\`\n`}
        scopeId="note1"
        onUpdateMarkdown={onUpdateMarkdown}
      />,
    );

    // Auto-detected scene name appears; NEVER auto-renders before explicit click
    expect(await screen.findByText('SineWave')).toBeTruthy();
    expect(renderSpy).not.toHaveBeenCalled();

    // Toggle code editor visible
    const toggleBtn = screen.getByRole('button', { name: /Code/i });
    fireEvent.click(toggleBtn);
    expect(screen.getByLabelText('Manim Python code')).toBeTruthy();

    // Select quality qm and click explicit Approve & Render
    fireEvent.change(screen.getByLabelText('Manim quality'), { target: { value: 'qm' } });
    const renderBtn = screen.getByRole('button', { name: /Approve & Render/i });
    await waitFor(() => expect((renderBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(renderBtn);

    await waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1));
    const callArg = renderSpy.mock.calls[0]![0];
    expect(callArg.approved).toBe(true);
    expect(callArg.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(callArg.quality).toBe('qm');
    expect(callArg.format).toBe('mp4');

    // Video player renders with controls & loop
    await waitFor(() => {
      const video = document.querySelector('video');
      expect(video).toBeTruthy();
      expect(video?.hasAttribute('controls')).toBe(true);
      expect(video?.hasAttribute('loop')).toBe(true);
    });
  });

  it('renders dedicated Manim nodes (extra.adstraticaKind = "manim") in CanvasNodeCard', async () => {
    const manimNode: MindspaceNode = {
      id: 'node_manim_1',
      layerId: 'layer_1',
      type: 'text',
      x: 100,
      y: 100,
      width: 440,
      height: 320,
      text: 'from manim import *\nclass BoxDemo(Scene):\n    def construct(self):\n        pass',
      label: 'Manim Scene 1',
      displayMode: 'inline',
      childLayerId: null,
      targetLayerId: null,
      noteRelPath: null,
      linkedNoteId: null,
      linkedFromNodeId: null,
      zIndex: 1,
      showGhostPreview: false,
      ghostPreview: false,
      extra: {
        adstraticaKind: 'manim',
        manimQuality: 'ql',
        manimFormat: 'gif',
        manimSceneName: 'BoxDemo',
      },
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };

    render(
      <CanvasNodeCard
        node={manimNode}
        isSelected={false}
        zoom={1}
        links={[]}
        codeResults={{}}
        codeErrors={{}}
        runningBlockId={null}
        onSelect={vi.fn()}
        onChangeDisplayMode={vi.fn()}
        onUpdatePosition={vi.fn()}
        onUpdateText={vi.fn()}
        onEnterLayer={vi.fn()}
        onAddZNote={vi.fn()}
        onOpenLinkModal={vi.fn()}
        onDelete={vi.fn()}
        onRequestRunCode={vi.fn()}
        onOpenWikilink={vi.fn()}
      />,
    );

    expect(screen.getByTestId('manim-node-card-node_manim_1')).toBeTruthy();
    expect(await screen.findByTestId('manim-block-node_node_manim_1')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Approve & Render/i })).toBeTruthy();
  });
});
