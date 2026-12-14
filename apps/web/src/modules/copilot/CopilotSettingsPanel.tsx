import { useEffect, useState, type FormEvent } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { CopilotProfile } from '@adstratica/shared';
import { copilotApi } from './api';
import { copilotActions } from './copilotStore';

export function CopilotSettingsPanel() {
  const [profiles, setProfiles] = useState<CopilotProfile[]>([]);
  const [daemonUrl, setDaemonUrl] = useState('http://127.0.0.1:8765');
  const [whisperUrl, setWhisperUrl] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [profileId, setProfileId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [promptInstructions, setPromptInstructions] = useState('');
  const [outputSections, setOutputSections] = useState('Notes, Action Items, Cues');
  const [entityTypes, setEntityTypes] = useState('Person, Concept, Task');
  const [noteTemplate, setNoteTemplate] = useState('## Notes\n{notes}\n');
  const [speakerLabels, setSpeakerLabels] = useState('[Me], [Other]');
  const [defaultModel, setDefaultModel] = useState('gemini-4-hydrogen-medium');
  const [recapModel, setRecapModel] = useState('gemini-4-neon-medium');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    try {
      const [pRes, cRes] = await Promise.all([
        copilotApi.listProfiles(),
        copilotApi.getConfig().catch(() => null),
      ]);
      setProfiles(pRes.profiles ?? []);
      if (cRes) {
        setDaemonUrl(cRes.daemonUrl);
        setWhisperUrl(cRes.whisperUrl ?? '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load copilot settings');
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  function startEdit(p: CopilotProfile) {
    setEditingId(p.id);
    setProfileId(p.id);
    setName(p.name);
    setDescription(p.description);
    setPromptInstructions(p.promptInstructions);
    setOutputSections(p.outputSections.join(', '));
    setEntityTypes(p.entityTypes.join(', '));
    setNoteTemplate(p.noteTemplate);
    setSpeakerLabels(p.speakerLabels.join(', '));
    setDefaultModel(p.defaultModel);
    setRecapModel(p.recapModel);
    setError(null);
    setMessage(null);
  }

  function resetForm() {
    setEditingId(null);
    setProfileId('');
    setName('');
    setDescription('');
    setPromptInstructions('');
    setOutputSections('Notes, Action Items, Cues');
    setEntityTypes('Person, Concept, Task');
    setNoteTemplate('## Notes\n{notes}\n');
    setSpeakerLabels('[Me], [Other]');
    setDefaultModel('gemini-4-hydrogen-medium');
    setRecapModel('gemini-4-neon-medium');
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const cleanName = name.trim();
    const cleanInstructions = promptInstructions.trim();
    if (!cleanName || !cleanInstructions) {
      setError('Profile name and prompt instructions are required.');
      return;
    }

    const payload = {
      ...(profileId.trim() && !editingId ? { id: profileId.trim() } : {}),
      name: cleanName,
      description: description.trim(),
      promptInstructions: cleanInstructions,
      outputSections: outputSections
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      entityTypes: entityTypes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      noteTemplate,
      speakerLabels: speakerLabels
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      defaultModel: defaultModel.trim() || 'gemini-4-hydrogen-medium',
      recapModel: recapModel.trim() || 'gemini-4-neon-medium',
    };

    try {
      if (editingId) {
        await copilotApi.updateProfile(editingId, payload);
        setMessage(`Updated profile "${cleanName}".`);
      } else {
        await copilotApi.createProfile(payload);
        setMessage(`Created custom profile "${cleanName}".`);
      }
      resetForm();
      await loadAll();
      await copilotActions.refreshProfiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile');
    }
  }

  async function handleDelete(p: CopilotProfile) {
    setError(null);
    setMessage(null);
    try {
      await copilotApi.deleteProfile(p.id);
      setMessage(`Deleted profile "${p.name}".`);
      if (editingId === p.id) resetForm();
      await loadAll();
      await copilotActions.refreshProfiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete profile');
    }
  }

  async function handleSaveConfig(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await copilotApi.updateConfig({
        daemonUrl: daemonUrl.trim(),
        whisperUrl: whisperUrl.trim() || null,
      });
      setMessage('Saved Copilot daemon & Whisper configuration.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save daemon config');
    }
  }

  return (
    <div className="space-y-6">
      {message && (
        <div
          className="rounded-lg border px-4 py-2 text-xs"
          style={{ borderColor: 'var(--success)', color: 'var(--success)' }}
        >
          {message}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-lg border px-4 py-2 text-xs"
          style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
        >
          {error}
        </div>
      )}

      {/* Existing Profiles */}
      <div className="space-y-3">
        <h3 className="text-base font-semibold">Copilot Use-Case Profiles</h3>
        <div className="grid gap-3 md:grid-cols-2">
          {profiles.map((p) => (
            <div
              key={p.id}
              data-testid={`copilot-profile-card-${p.id}`}
              className="rounded-xl border p-3.5 space-y-2 text-xs"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-sm">{p.name}</div>
                  <div className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                    {p.id} {p.builtIn ? '· Built-in' : '· Custom'}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Edit ${p.name}`}
                    onClick={() => startEdit(p)}
                    className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px]"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <Pencil className="h-3 w-3" />
                    Edit
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${p.name}`}
                    disabled={p.builtIn}
                    onClick={() => void handleDelete(p)}
                    className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-40"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <Trash2 className="h-3 w-3" />
                    Delete
                  </button>
                </div>
              </div>
              <p style={{ color: 'var(--text-muted)' }}>{p.description}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Create / Edit Profile Form */}
      <form
        onSubmit={handleSaveProfile}
        className="rounded-xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-semibold">
            {editingId ? `Edit Profile (${editingId})` : 'Create Custom Profile'}
          </h4>
          {editingId && (
            <button type="button" onClick={resetForm} className="text-xs underline">
              Cancel Edit
            </button>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {!editingId && (
            <label className="space-y-1 text-xs">
              <span>Profile ID (optional slug)</span>
              <input
                type="text"
                placeholder="e.g. medical-consult"
                value={profileId}
                onChange={(e) => setProfileId(e.target.value)}
                className="w-full rounded-lg border px-3 py-1.5 outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          )}
          <label className="space-y-1 text-xs">
            <span>Profile Name</span>
            <input
              type="text"
              placeholder="e.g. Engineering Standup"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span>Description</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span>Output Sections (comma-separated)</span>
            <input
              type="text"
              value={outputSections}
              onChange={(e) => setOutputSections(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span>Entity Types (comma-separated)</span>
            <input
              type="text"
              value={entityTypes}
              onChange={(e) => setEntityTypes(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span>Speaker Labels (comma-separated)</span>
            <input
              type="text"
              value={speakerLabels}
              onChange={(e) => setSpeakerLabels(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span>Default Model (agy)</span>
            <input
              type="text"
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span>Recap Model (agy)</span>
            <input
              type="text"
              value={recapModel}
              onChange={(e) => setRecapModel(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
        </div>

        <label className="block space-y-1 text-xs">
          <span>Prompt Instructions</span>
          <textarea
            rows={3}
            placeholder="Describe what the copilot should extract and suggest..."
            value={promptInstructions}
            onChange={(e) => setPromptInstructions(e.target.value)}
            className="w-full rounded-lg border px-3 py-2 outline-none"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          />
        </label>

        <label className="block space-y-1 text-xs">
          <span>Note Template</span>
          <textarea
            rows={2}
            value={noteTemplate}
            onChange={(e) => setNoteTemplate(e.target.value)}
            className="w-full rounded-lg border px-3 py-2 font-mono outline-none"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          />
        </label>

        <button
          type="submit"
          className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white"
          style={{ backgroundColor: 'var(--accent)' }}
        >
          <Plus className="h-3.5 w-3.5" />
          {editingId ? 'Save Profile Changes' : 'Create Profile'}
        </button>
      </form>

      {/* Daemon & Whisper Endpoint Config */}
      <form
        onSubmit={handleSaveConfig}
        className="rounded-xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      >
        <h4 className="text-sm font-semibold">Python Daemon (127.0.0.1:8765) & Whisper Config</h4>
        <div className="grid gap-3 sm:grid-cols-2 text-xs">
          <label className="space-y-1">
            <span>Daemon URL</span>
            <input
              type="text"
              value={daemonUrl}
              onChange={(e) => setDaemonUrl(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="space-y-1">
            <span>External Whisper URL (optional)</span>
            <input
              type="text"
              placeholder="Managed local Vulkan whisper-server"
              value={whisperUrl}
              onChange={(e) => setWhisperUrl(e.target.value)}
              className="w-full rounded-lg border px-3 py-1.5 outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
        </div>
        <button
          type="submit"
          className="rounded-lg border px-3 py-1.5 text-xs font-medium"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          Save Daemon Config
        </button>
      </form>
    </div>
  );
}
