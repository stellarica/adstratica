import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type {
  DidAlter,
  DidAnalyticsResponse,
  DidCoFrontState,
  DidJournalEntry,
  DidPoll,
  DidSubsystem,
} from '@adstratica/shared';
import { setAuthToken } from '../../../api/tokenStorage';
import { didModule } from '../index';
import { DidPage } from '../DidPage';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeBaseState() {
  const alters: DidAlter[] = [
    {
      id: 'alter_astra',
      name: 'Astra',
      pronouns: 'they/them',
      role: 'Host',
      description: 'Organizer',
      color: '#38BDF8',
      avatarUrl: null,
      subsystemId: 'sub_core',
      subsystemIds: ['sub_core'],
      privacy: 'private',
      isArchived: false,
      metadata: { Comfort: 'Tea' },
      createdAtMs: 1700000000000,
      updatedAtMs: 1700000000000,
    },
    {
      id: 'alter_vesper',
      name: 'Vesper',
      pronouns: 'she/her',
      role: 'Protector',
      description: 'Evening watch',
      color: '#F472B6',
      avatarUrl: null,
      subsystemId: null,
      subsystemIds: [],
      privacy: 'private',
      isArchived: false,
      metadata: {},
      createdAtMs: 1700000000000,
      updatedAtMs: 1700000000000,
    },
  ];
  const subsystems: DidSubsystem[] = [
    {
      id: 'sub_core',
      name: 'Core Fronters',
      description: 'Primary group',
      color: '#10B981',
      parentSubsystemId: null,
      memberIds: ['alter_astra'],
      createdAtMs: 1700000000000,
      updatedAtMs: 1700000000000,
    },
  ];
  const frontState: DidCoFrontState = {
    activeSwitches: [
      {
        id: 'sw_1',
        memberIds: ['alter_astra'],
        customFrontIds: [],
        customStatus: 'Focused',
        note: null,
        startTimeMs: 1700000000000,
        endTimeMs: null,
        createdAtMs: 1700000000000,
      },
    ],
    activeMemberIds: ['alter_astra'],
    customFrontIds: [],
    customStatus: 'Focused',
    note: null,
    startedAtMs: 1700000000000,
  };
  const analytics: DidAnalyticsResponse = {
    fromMs: 0,
    toMs: 1700003600000,
    totalFrontedMs: 3600000,
    coFrontOverlapMs: 0,
    entries: [
      {
        memberId: 'alter_astra',
        memberName: 'Astra',
        color: '#38BDF8',
        totalDurationMs: 3600000,
        switchCount: 1,
        percentage: 100,
      },
      {
        memberId: 'alter_vesper',
        memberName: 'Vesper',
        color: '#F472B6',
        totalDurationMs: 0,
        switchCount: 0,
        percentage: 0,
      },
    ],
    subsystems: [
      {
        subsystemId: 'sub_core',
        subsystemName: 'Core Fronters',
        color: '#10B981',
        totalDurationMs: 3600000,
        memberCount: 1,
        percentage: 100,
      },
    ],
    coFrontPairs: [],
  };
  const journals: DidJournalEntry[] = [
    {
      id: 'j_1',
      authorMemberIds: ['alter_astra'],
      title: 'Check-in Log',
      content: 'Steady today using [[Grounding Anchor]].',
      tags: ['daily'],
      mood: 'Calm',
      isPrivate: false,
      createdAtMs: 1700000000000,
      updatedAtMs: 1700000000000,
    },
  ];
  const polls: DidPoll[] = [
    {
      id: 'poll_1',
      question: 'Dinner?',
      description: 'Pick evening meal',
      allowMultiple: false,
      isClosed: false,
      options: [
        { id: 'opt_1', label: 'Pasta' },
        { id: 'opt_2', label: 'Soup' },
      ],
      votes: [],
      createdAtMs: 1700000000000,
      expiresAtMs: null,
    },
  ];

  return { alters, subsystems, frontState, analytics, journals, polls };
}

describe('DID System Manager Module (M3)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    setAuthToken('ads_test_did_token_00000000000000000000000000000');
  });

  it('preserves M1 didModule manifest metadata and Go to DID System Manager command', () => {
    expect(didModule.id).toBe('did');
    expect(didModule.label).toBe('DID System');
    expect(didModule.route).toBe('/did');
    expect(didModule.order).toBe(4);
    expect(didModule.commands[0]?.id).toBe('did.open');
    expect(didModule.commands[0]?.label).toBe('Go to DID System Manager');
  });

  it('renders all 5 core sections visibly on mount with TEST_INFRA anchors and zero NaN', async () => {
    const state = makeBaseState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/did/alters')) return jsonResponse({ alters: state.alters });
        if (url.includes('/api/v1/did/subsystems')) return jsonResponse({ subsystems: state.subsystems });
        if (url.includes('/api/v1/did/custom-fronts')) return jsonResponse({ customFronts: [] });
        if (url.includes('/api/v1/did/front')) return jsonResponse(state.frontState);
        if (url.includes('/api/v1/did/history')) return jsonResponse({ switches: state.frontState.activeSwitches });
        if (url.includes('/api/v1/did/analytics')) return jsonResponse(state.analytics);
        if (url.includes('/api/v1/did/journals')) return jsonResponse({ journals: state.journals });
        if (url.includes('/api/v1/did/polls')) return jsonResponse({ polls: state.polls });
        return jsonResponse({});
      }),
    );

    const { container } = render(<DidPage />);

    await screen.findByTestId('did-alter-card-alter_astra');
    expect(screen.getByTestId('did-cofront-bar')).toBeInTheDocument();
    expect(screen.getByTestId('did-subsystem-filter')).toBeInTheDocument();
    expect(screen.getByTestId('did-timeline')).toBeInTheDocument();
    expect(screen.getByTestId('did-analytics')).toBeInTheDocument();
    expect(screen.getByText('Check-in Log')).toBeInTheDocument();
    expect(screen.getByText('Dinner?')).toBeInTheDocument();
    expect(screen.getByText('Simply Plural JSON Import / Export')).toBeInTheDocument();
    expect(container.textContent).not.toContain('NaN');

    // Subsystem filtering hides Vesper when Core Fronters is selected
    fireEvent.change(screen.getByTestId('did-subsystem-filter'), {
      target: { value: 'sub_core' },
    });
    expect(screen.getByTestId('did-alter-card-alter_astra')).toBeInTheDocument();
    expect(screen.queryByTestId('did-alter-card-alter_vesper')).not.toBeInTheDocument();
  });

  it('updates co-fronting bar, creates fronter-tagged journal, votes in poll, and surfaces Simply Plural errors cleanly', async () => {
    const state = makeBaseState();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.includes('/api/v1/did/alters') && method === 'GET') {
        return jsonResponse({ alters: state.alters });
      }
      if (url.includes('/api/v1/did/subsystems') && method === 'GET') {
        return jsonResponse({ subsystems: state.subsystems });
      }
      if (url.includes('/api/v1/did/custom-fronts')) {
        return jsonResponse({ customFronts: [] });
      }
      if (url.endsWith('/api/v1/did/front') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          memberIds?: string[];
          customStatus?: string | null;
        };
        state.frontState = {
          ...state.frontState,
          activeMemberIds: body.memberIds ?? [],
          customStatus: body.customStatus ?? null,
        };
        return jsonResponse(state.frontState);
      }
      if (url.endsWith('/api/v1/did/front') && method === 'GET') {
        return jsonResponse(state.frontState);
      }
      if (url.includes('/api/v1/did/history')) {
        return jsonResponse({ switches: state.frontState.activeSwitches });
      }
      if (url.includes('/api/v1/did/analytics')) {
        return jsonResponse({
          ...state.analytics,
          totalFrontedMs: 0,
          entries: state.analytics.entries.map((e) => ({ ...e, totalDurationMs: 0, percentage: 0 })),
        });
      }
      if (url.endsWith('/api/v1/did/journals') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          title: string;
          content: string;
          authorMemberIds?: string[];
        };
        const created = {
          id: 'j_new',
          authorMemberIds: body.authorMemberIds ?? [],
          title: body.title,
          content: body.content,
          tags: [],
          mood: null,
          isPrivate: false,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        };
        state.journals = [created, ...state.journals];
        return jsonResponse(created, 201);
      }
      if (url.includes('/api/v1/did/journals')) {
        return jsonResponse({ journals: state.journals });
      }
      if (url.includes('/api/v1/did/polls/poll_1/vote') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          memberId: string;
          optionId: string;
        };
        state.polls[0]!.votes.push({
          memberId: body.memberId,
          optionId: body.optionId,
          comment: null,
          votedAtMs: Date.now(),
        });
        return jsonResponse(state.polls[0]);
      }
      if (url.includes('/api/v1/did/polls')) {
        return jsonResponse({ polls: state.polls });
      }
      if (url.includes('/api/v1/did/import/simply-plural') && method === 'POST') {
        return jsonResponse(
          { error: 'Simply Plural payload contains no recognized sections', code: 'VALIDATION_ERROR' },
          400,
        );
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<DidPage />);
    await screen.findByTestId('did-alter-card-alter_vesper');

    // Empty analytics shows 0.0% without NaN
    expect(screen.getAllByText(/0\.0%/).length).toBeGreaterThan(0);

    // Add Vesper as co-fronter via CoFrontBar select + button
    fireEvent.change(screen.getByLabelText('Add co-fronter'), {
      target: { value: 'alter_vesper' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Add Co-Fronter/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/did/front'),
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('alter_vesper'),
        }),
      );
    });

    // Vote on poll option Pasta
    fireEvent.click(screen.getByRole('button', { name: 'Pasta' }));
    await waitFor(() => {
      expect(screen.getByText('1 vote · Open')).toBeInTheDocument();
    });

    // Submit a journal entry (auto-tagged with active fronters)
    fireEvent.change(screen.getByLabelText('Journal title'), {
      target: { value: 'Evening Co-Front Note' },
    });
    fireEvent.change(screen.getByLabelText('Journal content'), {
      target: { value: 'Feeling steady together.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save Journal/i }));
    await screen.findByText('Evening Co-Front Note');

    // Invalid Simply Plural JSON triggers role="alert"
    fireEvent.change(screen.getByLabelText('Simply Plural JSON payload'), {
      target: { value: '{not json' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Import Simply Plural JSON/i }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent(/Invalid JSON syntax/i);

    // Server 400 rejection renders server message cleanly
    fireEvent.change(screen.getByLabelText('Simply Plural JSON payload'), {
      target: { value: '{}' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Import Simply Plural JSON/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/no recognized sections/i);
    });
  });

  it('retains Timeline & Analytics date-range filter without resetting to unfiltered and clears Alter form when switching Edit -> Add', async () => {
    const state = makeBaseState();
    state.subsystems.push({
      id: 'sub_night',
      name: 'Night Crew',
      description: 'Evening team',
      color: '#6366F1',
      parentSubsystemId: null,
      memberIds: ['alter_astra'],
      createdAtMs: 1700000000000,
      updatedAtMs: 1700000000000,
    });
    state.alters[0]!.subsystemIds = ['sub_core', 'sub_night'];

    const historyCalls: string[] = [];
    const analyticsCalls: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/did/alters')) return jsonResponse({ alters: state.alters });
      if (url.includes('/api/v1/did/subsystems')) return jsonResponse({ subsystems: state.subsystems });
      if (url.includes('/api/v1/did/custom-fronts')) return jsonResponse({ customFronts: [] });
      if (url.includes('/api/v1/did/front')) return jsonResponse(state.frontState);
      if (url.includes('/api/v1/did/history')) {
        historyCalls.push(url);
        return jsonResponse({ switches: state.frontState.activeSwitches });
      }
      if (url.includes('/api/v1/did/analytics')) {
        analyticsCalls.push(url);
        return jsonResponse(state.analytics);
      }
      if (url.includes('/api/v1/did/journals')) return jsonResponse({ journals: state.journals });
      if (url.includes('/api/v1/did/polls')) return jsonResponse({ polls: state.polls });
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<DidPage />);
    const astraCard = await screen.findByTestId('did-alter-card-alter_astra');

    // Renders all subsystemIds badges on alter card
    expect(astraCard).toHaveTextContent('Core Fronters');
    expect(astraCard).toHaveTextContent('Night Crew');

    // Initial mount calls once without from/to
    expect(historyCalls).toHaveLength(1);
    expect(analyticsCalls).toHaveLength(1);

    // Apply explicit date range
    fireEvent.change(screen.getByLabelText('Analytics from date'), {
      target: { value: '2026-11-01' },
    });
    fireEvent.change(screen.getByLabelText('Analytics to date'), {
      target: { value: '2026-11-15' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply Range' }));

    await waitFor(() => {
      expect(historyCalls).toHaveLength(2);
      expect(analyticsCalls).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'Apply Range' })).not.toBeDisabled();
    });

    // Must NOT fire a 3rd unfiltered refreshAll('', '') call!
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(historyCalls).toHaveLength(2);
    expect(analyticsCalls).toHaveLength(2);
    expect(historyCalls[1]).toContain('from=2026-11-01');
    expect(historyCalls[1]).toContain('to=2026-11-15');
    expect(analyticsCalls[1]).toContain('from=2026-11-01');
    expect(analyticsCalls[1]).toContain('to=2026-11-15');

    // Switching from Edit Alter -> Add Alter clears form fields
    fireEvent.click(screen.getByRole('button', { name: 'Edit Astra' }));
    expect(screen.getByLabelText('Alter name')).toHaveValue('Astra');
    fireEvent.click(screen.getByRole('button', { name: /Add Alter/i }));
    expect(screen.getByLabelText('Alter name')).toHaveValue('');
    expect(screen.getByLabelText('Alter pronouns')).toHaveValue('');
  });
});
