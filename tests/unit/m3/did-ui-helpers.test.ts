import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dateRangeToQueryParams,
  filterAlters,
  formatCustomFieldsText,
  formatDurationMs,
  formatPercentageLabel,
  parseCustomFieldsText,
  safePercentage,
  tallyPollVotes,
} from '../../../apps/web/src/modules/did/utils.ts';

test('M3 UI Helpers: safePercentage and formatPercentageLabel never emit NaN', () => {
  assert.equal(safePercentage(0, 0), 0);
  assert.equal(safePercentage(10, 0), 0);
  assert.equal(safePercentage(Number.NaN, 100), 0);
  assert.equal(safePercentage(60, 90), 66.67);
  assert.equal(safePercentage(150, 100), 100);

  assert.equal(formatPercentageLabel(0), '0.0%');
  assert.equal(formatPercentageLabel(Number.NaN), '0.0%');
  assert.equal(formatPercentageLabel(66.67), '66.7%');
});

test('M3 UI Helpers: formatDurationMs handles zero, seconds, minutes, hours, and days', () => {
  assert.equal(formatDurationMs(0), '0m');
  assert.equal(formatDurationMs(-500), '0m');
  assert.equal(formatDurationMs(Number.NaN), '0m');
  assert.equal(formatDurationMs(45_000), '45s');
  assert.equal(formatDurationMs(12 * 60_000), '12m');
  assert.equal(formatDurationMs(90 * 60_000), '1h 30m');
  assert.equal(formatDurationMs(26 * 3_600_000), '1d 2h');
});

test('M3 UI Helpers: filterAlters filters by subsystem, search text, and archived flag', () => {
  const alters = [
    {
      id: 'a1',
      name: 'Astra',
      pronouns: 'they/them',
      role: 'Host',
      description: 'Daily organizer',
      color: '#38BDF8',
      avatarUrl: null,
      subsystemId: 'sub1',
      subsystemIds: ['sub1'],
      isArchived: false,
      metadata: {},
      createdAtMs: 1,
      updatedAtMs: 1,
    },
    {
      id: 'a2',
      name: 'Vesper',
      pronouns: 'she/her',
      role: 'Protector',
      description: 'Night watch',
      color: '#F472B6',
      avatarUrl: null,
      subsystemId: 'sub2',
      subsystemIds: ['sub2'],
      isArchived: false,
      metadata: {},
      createdAtMs: 2,
      updatedAtMs: 2,
    },
    {
      id: 'a3',
      name: 'Echo',
      pronouns: 'it/its',
      role: 'Archivist',
      description: 'Dormant',
      color: '#64748B',
      avatarUrl: null,
      subsystemId: 'sub1',
      subsystemIds: ['sub1'],
      isArchived: true,
      metadata: {},
      createdAtMs: 3,
      updatedAtMs: 3,
    },
  ];

  assert.deepEqual(
    filterAlters(alters, {}).map((a) => a.id),
    ['a1', 'a2'],
  );
  assert.deepEqual(
    filterAlters(alters, { includeArchived: true }).map((a) => a.id),
    ['a1', 'a2', 'a3'],
  );
  assert.deepEqual(
    filterAlters(alters, { subsystemId: 'sub1' }).map((a) => a.id),
    ['a1'],
  );
  assert.deepEqual(
    filterAlters(alters, { search: 'protector' }).map((a) => a.id),
    ['a2'],
  );
});

test('M3 UI Helpers: tallyPollVotes and custom fields parsing', () => {
  const emptyTally = tallyPollVotes({
    id: 'p1',
    question: 'Dinner?',
    description: null,
    allowMultiple: false,
    isClosed: false,
    options: [
      { id: 'o1', label: 'Pasta' },
      { id: 'o2', label: 'Soup' },
    ],
    votes: [],
    createdAtMs: 1,
    expiresAtMs: null,
  });
  assert.equal(emptyTally.totalVotes, 0);
  assert.equal(emptyTally.percentagesByOption.o1, 0);

  const filledTally = tallyPollVotes({
    id: 'p1',
    question: 'Dinner?',
    description: null,
    allowMultiple: false,
    isClosed: false,
    options: [
      { id: 'o1', label: 'Pasta' },
      { id: 'o2', label: 'Soup' },
    ],
    votes: [
      { memberId: 'a1', optionId: 'o1', comment: null, votedAtMs: 1 },
      { memberId: 'a2', optionId: 'o1', comment: null, votedAtMs: 2 },
      { memberId: 'a3', optionId: 'o2', comment: null, votedAtMs: 3 },
    ],
    createdAtMs: 1,
    expiresAtMs: null,
  });
  assert.equal(filledTally.totalVotes, 3);
  assert.equal(filledTally.countsByOption.o1, 2);
  assert.equal(filledTally.percentagesByOption.o1, 66.67);

  const parsed = parseCustomFieldsText('Comfort: Tea\nTimezone: UTC-3\nInvalidLine');
  assert.deepEqual(parsed, { Comfort: 'Tea', Timezone: 'UTC-3' });
  assert.equal(formatCustomFieldsText(parsed), 'Comfort: Tea\nTimezone: UTC-3');
  assert.deepEqual(dateRangeToQueryParams(' 2026-01-01 ', ''), { from: '2026-01-01' });
});
