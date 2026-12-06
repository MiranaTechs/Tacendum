import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import {
  copySavedPrompt,
  deleteSavedPrompt,
  disconnectAllMachines,
  disconnectMachine,
  loadLeftovers,
  loadWithdrawalCandidates,
  stopSharing,
  STOP_SHARING_COPY,
  WITHDRAW_COPY,
  withdrawSharing,
  withdrawSharingById,
  type LeftoverMachine,
  type LeftoverPrompt,
  type LeftoverSharing,
  type Leftovers,
  type MachineProgress,
  type WithdrawalCandidate,
} from '../legacyAgents';
import { useTheme, type Theme } from '../theme';
import { InfoDisclosure } from './InfoDisclosure';
import {
  InlineError,
  InlineNotice,
  OutlineButton,
  TextAction,
} from './primitives';
import {
  field,
  fieldFocused,
  groupedCell,
  groupedHeading,
  groupedRow,
  groupedRowBody,
  placeholderColor,
} from './recipes';
import { DEVICE_NOUN } from '../deviceNoun';
import { VAULT } from '../vault';

/**
 * "Old AI connections" in Settings: everything earlier versions set up with
 * AI agents, and the way to undo each. Shown only while something is left
 * (legacyAgents.hasLeftovers). Disconnect and Stop sharing use the routes
 * earlier versions used; saved prompts can be read, copied and deleted.
 */
export const LEGACY_AGENTS_COPY = {
  title: 'Old AI connections',
  summary: 'Machines, sharing and saved prompts from earlier versions',
  lead: 'Tacendum no longer works with AI agents. Disconnect what earlier versions set up.',
  infoLabel: 'What disconnecting does',
  info: [
    'Disconnect retires a machine’s key for good. It can never connect to Tacendum or message you again.',
    'Stop sharing takes back your permission for an agent to receive your messages. Tacendum tries to notify the chats you share with it. People using earlier versions may see a notice. You can write to it again only if no other record here marks it as an AI agent.',
    'A machine that isn’t listed here can be retired from the computer it runs on. The steps are in Tacendum’s source code: Settings › About › Source code.',
    `Saved prompts are kept only on this ${DEVICE_NOUN}. Copy any you want to keep. Deleting a chat or blocking the person in it deletes its saved prompts.`,
    'Turn off sharing asks the server to withdraw any permission an earlier version gave an AI agent to receive your messages, even one never recorded here. If there was none, nothing changes.',
    'For an agent that isn’t listed, enter its Tacendum ID to turn off sharing with it.',
  ],
  machinesHeader: 'Your machines',
  sharingHeader: 'Sharing',
  /** Accounts a room here names as an AI agent (its class there, or the AI
   * label on its messages) with no sharing recorded on this device. */
  candidatesHeader: 'AI agents in your chats',
  candidateRooms: (rooms: readonly string[]) => `In ${rooms.join(', ')}`,
  /** Withdrawal only: asks the server, records and marks nothing here. */
  turnOff: 'Turn off sharing',
  /** The form for an agent no list here shows. */
  byIdHeader: 'Turn off sharing by ID',
  idLabel: 'Tacendum ID',
  idPlaceholder: 'Paste or type a Tacendum ID',
  promptsHeader: 'Saved prompts',
  machineState: {
    connected: 'Connected',
    disconnected: 'Disconnected',
    possible: 'May be one of your machines',
    elsewhere: 'Recorded on your other device — disconnect it there',
  },
  disconnect: 'Disconnect',
  disconnectQuestion: 'Retire this machine’s key for good?',
  notNow: 'Not now',
  disconnected: 'Disconnected. Its key is retired for good.',
  sharingState: 'Can receive your messages',
  stopSharing: 'Stop sharing',
  promptFor: (name: string) => `For ${name}`,
  show: 'Show',
  hide: 'Hide',
  copy: 'Copy',
  delete: 'Delete',
  deleteQuestion: 'Delete this saved prompt?',
  copied: 'Copied.',
  empty: 'Nothing left to disconnect.',
  /** This device's records could not be read. */
  loadFailed: 'Couldn’t load what earlier versions set up. Try again later.',
  /** The footer of a conversation with a recognised AI agent, by record. */
  footer: {
    machine:
      'This is one of your machines. Tacendum no longer works with AI agents, so this chat is read-only.',
    sibling:
      'One of your other devices connected this machine. Tacendum no longer works with AI agents, so this chat is read-only. Disconnect it from that device.',
    grant:
      'You allowed this AI agent to receive your messages. Tacendum no longer works with AI agents, so this chat is read-only until you stop sharing.',
    disconnected: 'Disconnected.',
  },
} as const;

const COPY = LEGACY_AGENTS_COPY;

/**
 * The account-deletion panel's words: shown when the server refused to
 * delete an account that still has machines. Machines this device recorded
 * go through "Disconnect all"; a contact that may be a machine is tried on
 * its own. Nothing here promises a later app update: a machine nobody can
 * reach from here is retired from its computer, or waits for a change on the
 * server.
 */
export const MACHINE_DELETION_COPY = {
  title: 'Disconnect your machines first',
  line: 'This account still has machines connected. Disconnect them, then delete your account.',
  disconnectAll: 'Disconnect all',
  /** Before "Disconnect all" acts: what it does, and to how many. */
  retireStatement: (count: number) =>
    count === 1
      ? 'This permanently retires the key of the listed connected machine.'
      : 'This permanently retires the keys of the listed connected machines.',
  /** The button that confirms it, with the count. */
  retireConfirm: (count: number) =>
    count === 1 ? 'Disconnect 1 machine' : `Disconnect ${count} machines`,
  notNow: 'Not now',
  state: {
    connected: 'Connected',
    disconnecting: 'Disconnecting…',
    disconnected: 'Disconnected',
    waiting: (seconds: number) => `Waiting ${seconds} s before retrying.`,
  },
  /** After a run retired the listed machines. It never says every machine
   * is gone: one this list cannot show can still hold the account. */
  doneLockOn:
    'The listed machines are disconnected. Enter your code and try deleting your account again.',
  doneLockOff: 'The listed machines are disconnected. Try deleting your account again.',
  /** A refusal with nothing on this list left to disconnect: every machine
   * the server still counts is one this list cannot show. */
  unseenCounted: (serverCount: number) =>
    serverCount === 1
      ? 'The server still counts 1 machine that this list doesn’t show. Retire it from the computer it runs on — the steps are in Tacendum’s source code: Settings › About › Source code. If you can’t, deleting this account has to wait for a change on Tacendum’s side.'
      : `The server still counts ${serverCount} machines that this list doesn’t show. Retire them from the computer they run on — the steps are in Tacendum’s source code: Settings › About › Source code. If you can’t, deleting this account has to wait for a change on Tacendum’s side.`,
  unseenUncounted:
    'A machine this list doesn’t show is still connected. Retire it from the computer it runs on — the steps are in Tacendum’s source code: Settings › About › Source code. If you can’t, deleting this account has to wait for a change on Tacendum’s side.',
} as const;

type Outcome = { tone: 'ok' | 'err'; text: string };

/** The result of the last action on one row, with the row as it was then. */
interface Settled<T> {
  row: T;
  outcome: Outcome;
  /** Bumped per result, so the same result twice is announced twice. */
  seq: number;
}

/**
 * Results kept by the list that draws the rows, not by the rows. The reload
 * that follows an action can change a row (a machine becomes Disconnected)
 * or take it off the list (a grant withdrawn, a contact the server says is
 * not a machine); the result must stay on screen either way.
 */
function useSettled<T extends { id: string }>() {
  const [settled, setSettled] = useState<ReadonlyMap<string, Settled<T>>>(
    () => new Map(),
  );
  const report = useCallback((row: T, outcome: Outcome | null) => {
    setSettled(prev => {
      const next = new Map(prev);
      if (outcome === null) next.delete(row.id);
      else next.set(row.id, { row, outcome, seq: (prev.get(row.id)?.seq ?? 0) + 1 });
      return next;
    });
  }, []);
  return [settled, report] as const;
}

/** The rows the list holds now, then each row an action took off it, drawn
 * with its result and nothing to press. */
function withSettled<T extends { id: string }>(
  live: readonly T[],
  settled: ReadonlyMap<string, Settled<T>>,
): { row: T; gone: boolean }[] {
  const ids = new Set(live.map(row => row.id));
  return [
    ...live.map(row => ({ row, gone: false })),
    ...[...settled.values()]
      .filter(entry => !ids.has(entry.row.id))
      .map(entry => ({ row: entry.row, gone: true })),
  ];
}

/** A machine row's key: the same before and after its Disconnect, so the
 * row, and anything it holds, is not remounted by the change of state. */
function machineKey(machine: LeftoverMachine): string {
  return machine.state === 'elsewhere' ? `elsewhere:${machine.id}` : machine.id;
}

export function LegacyAgentsSection({
  onChanged,
}: {
  /** Called after anything here changed what is left, so the owner can
   * decide whether the section still belongs in Settings. */
  onChanged?: () => void;
}) {
  const t = useTheme();
  const [left, setLeft] = useState<Leftovers | null>(null);
  const [failedToLoad, setFailedToLoad] = useState(false);
  /** The accounts rooms here name as AI agents with no sharing recorded,
   * or null until read. */
  const [candidates, setCandidates] = useState<WithdrawalCandidate[] | null>(null);
  const [candidatesFailed, setCandidatesFailed] = useState(false);
  const [machineResults, reportMachine] = useSettled<LeftoverMachine>();
  const [sharingResults, reportSharing] = useSettled<LeftoverSharing>();
  const [candidateResults, reportCandidate] = useSettled<WithdrawalCandidate>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await loadLeftovers();
      if (!alive.current) return;
      setLeft(next);
      setFailedToLoad(false);
    } catch {
      if (alive.current) setFailedToLoad(true);
    }
  }, []);

  // Read once: a withdrawal records nothing, so it changes no list here.
  const loadCandidates = useCallback(async () => {
    try {
      const next = await loadWithdrawalCandidates();
      if (!alive.current) return;
      setCandidates(next);
      setCandidatesFailed(false);
    } catch {
      if (alive.current) setCandidatesFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadCandidates();
  }, [load, loadCandidates]);

  const changed = useCallback(async () => {
    await load();
    onChanged?.();
  }, [load, onChanged]);

  // "Nothing" only from reads that worked: a list that could not be read is
  // never reported as empty.
  const nothing =
    left !== null &&
    candidates !== null &&
    left.machines.length === 0 &&
    left.sharing.length === 0 &&
    left.prompts.length === 0 &&
    candidates.length === 0;
  const machineRows = left ? withSettled(left.machines, machineResults) : [];
  const sharingRows = left ? withSettled(left.sharing, sharingResults) : [];

  // The lines outside the cells stand in line with the cells' words.
  const loose = { marginHorizontal: cellTextInset(t) };
  return (
    <View testID="legacy-agents">
      <Text
        style={[t.type.body, styles.lead, loose, { color: t.color.inkBody }]}
        testID="legacy-agents-lead"
      >
        {COPY.lead}
      </Text>
      <View style={loose}>
        <InfoDisclosure
          label={COPY.infoLabel}
          lines={COPY.info}
          testID="legacy-agents-info"
        />
        {failedToLoad || candidatesFailed ? (
          <InlineError message={COPY.loadFailed} testID="legacy-agents-load-error" />
        ) : null}
      </View>
      {nothing ? (
        <Text
          style={[t.type.compactBody, styles.lead, loose, { color: t.color.inkMuted }]}
          testID="legacy-agents-empty"
        >
          {COPY.empty}
        </Text>
      ) : null}

      {machineRows.length > 0 ? (
        <>
          <GroupHeading label={COPY.machinesHeader} />
          <Sheet>
            {machineRows.map(({ row: machine, gone }, i) => (
              <MachineRow
                key={machineKey(machine)}
                machine={machine}
                gone={gone}
                first={i === 0}
                result={machineResults.get(machine.id)}
                onResult={outcome => reportMachine(machine, outcome)}
                onChanged={changed}
              />
            ))}
          </Sheet>
        </>
      ) : null}

      {sharingRows.length > 0 ? (
        <>
          <GroupHeading label={COPY.sharingHeader} />
          <Sheet>
            {sharingRows.map(({ row: agent, gone }, i) => (
              <SharingRow
                key={agent.id}
                agent={agent}
                gone={gone}
                first={i === 0}
                result={sharingResults.get(agent.id)}
                onResult={outcome => reportSharing(agent, outcome)}
                onChanged={changed}
              />
            ))}
          </Sheet>
        </>
      ) : null}

      {candidates && candidates.length > 0 ? (
        <>
          <GroupHeading label={COPY.candidatesHeader} />
          <Sheet>
            {candidates.map((candidate, i) => (
              <CandidateRow
                key={candidate.id}
                candidate={candidate}
                first={i === 0}
                result={candidateResults.get(candidate.id)}
                onResult={outcome => reportCandidate(candidate, outcome)}
              />
            ))}
          </Sheet>
        </>
      ) : null}

      {left && left.prompts.length > 0 ? (
        <>
          <GroupHeading label={COPY.promptsHeader} />
          <Sheet>
            {left.prompts.map((prompt, i) => (
              <PromptRow key={prompt.id} prompt={prompt} first={i === 0} onChanged={changed} />
            ))}
          </Sheet>
        </>
      ) : null}

      {/* Always here, whatever the lists hold and in every session: a grant
          an earlier version never recorded leaves no other trace. */}
      <WithdrawByIdForm />
    </View>
  );
}

/**
 * An account a room here names as an AI agent, with no sharing recorded on
 * this device. Turn off sharing only withdraws (withdrawSharing): nothing is
 * recorded, nobody is told, and the account is not marked as anything, so
 * the row stays, and pressing again is safe. The result says only that
 * sharing is off now; the server's answer cannot say whether it was on.
 */
function CandidateRow({
  candidate,
  first,
  result,
  onResult,
}: {
  candidate: WithdrawalCandidate;
  first: boolean;
  result: Settled<WithdrawalCandidate> | undefined;
  onResult: (outcome: Outcome | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  /** Set synchronously: two taps in one tick both read `busy` as false. */
  const busyRef = useRef(false);
  const id = `legacy-candidate-${candidate.id}`;

  const turnOff = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    onResult(null);
    const outcome = await withdrawSharing(candidate.id);
    busyRef.current = false;
    setBusy(false);
    onResult(
      outcome.ok
        ? { tone: 'ok', text: WITHDRAW_COPY.done }
        : { tone: 'err', text: outcome.message },
    );
  };

  return (
    <Row first={first} testID={id}>
      <RowText
        title={candidate.name}
        detail={COPY.candidateRooms(candidate.rooms.map(room => room.name))}
      />
      <View style={styles.actions}>
        <TextAction
          label={COPY.turnOff}
          onPress={() => void turnOff()}
          disabled={busy}
          testID={`${id}-turn-off`}
        />
      </View>
      <OutcomeLine result={result} testID={id} />
    </Row>
  );
}

/**
 * Turn off sharing by typing or pasting exactly one Tacendum ID. The form
 * rejects the user's own ID when the local profile supplies it. Duress
 * validates the input and returns success for eligible IDs without sending
 * a request.
 */
function WithdrawByIdForm() {
  const t = useTheme();
  const [value, setValue] = useState('');
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Set synchronously: two taps in one tick both read `busy` as false. */
  const busyRef = useRef(false);
  const [result, setResult] = useState<Pick<Settled<unknown>, 'outcome' | 'seq'> | undefined>(
    undefined,
  );
  const empty = value.trim() === '';

  const submit = async () => {
    if (busyRef.current || empty) return;
    busyRef.current = true;
    setBusy(true);
    const outcome = await withdrawSharingById(value);
    busyRef.current = false;
    setBusy(false);
    setResult(prev => ({
      outcome: outcome.ok
        ? { tone: 'ok', text: WITHDRAW_COPY.done }
        : { tone: 'err', text: outcome.message },
      seq: (prev?.seq ?? 0) + 1,
    }));
  };

  return (
    <View testID="legacy-withdraw-id">
      <GroupHeading label={COPY.byIdHeader} />
      {/* The field stands in a cell, so its Surface fill reads against the
          cell rather than against the grouped ground. */}
      <View style={[groupedCell(t), { padding: t.space.s6 }]}>
        <TextInput
          value={value}
          onChangeText={next => {
            setValue(next);
            setResult(undefined);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={COPY.idPlaceholder}
          placeholderTextColor={placeholderColor(t)}
          accessibilityLabel={COPY.idLabel}
          autoCapitalize="characters"
          autoCorrect={false}
          keyboardAppearance={t.scheme}
          selectionColor={t.color.pine}
          cursorColor={t.color.pine}
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
          testID="legacy-withdraw-id-input"
          style={[field(t), focused ? fieldFocused(t) : null]}
        />
        <OutlineButton
          label={COPY.turnOff}
          size="compact"
          onPress={() => void submit()}
          disabled={busy || empty}
          testID="legacy-withdraw-id-submit"
          style={styles.action}
        />
        <OutcomeLine result={result} testID="legacy-withdraw-id" />
      </View>
    </View>
  );
}

/** Where the words of a cell's rows start: the cell's side margin plus the
 * rows' own inset. */
function cellTextInset(t: Theme): number {
  return (
    (groupedCell(t).marginHorizontal as number) +
    (groupedRow(t).paddingLeft as number)
  );
}

/** A group's heading above its cell, offered to the screen reader's
 * headings navigation. */
function GroupHeading({ label }: { label: string }) {
  const t = useTheme();
  return (
    <Text
      accessible
      accessibilityRole="header"
      style={[groupedHeading(t), { marginTop: t.space.s8 }]}
    >
      {label}
    </Text>
  );
}

/** One cell of the grouped list, as Settings draws its cells. */
function Sheet({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return <View style={groupedCell(t)}>{children}</View>;
}

/** One row of a cell: the grouped row, its words and actions stacked, with
 * the hairline between rows from the words' left edge above every row but
 * the first. */
function Row({
  first,
  testID,
  children,
}: {
  first: boolean;
  testID: string;
  children: React.ReactNode;
}) {
  const t = useTheme();
  return (
    <View testID={testID} style={groupedRow(t)}>
      <View
        style={[
          groupedRowBody(t, first),
          styles.rowBody,
          { paddingVertical: t.space.s4 },
        ]}
      >
        {children}
      </View>
    </View>
  );
}

/** A row's name and, unless the row has left the list, its state. */
function RowText({ title, detail }: { title: string; detail?: string }) {
  const t = useTheme();
  return (
    <>
      <Text style={[t.type.body, { color: t.color.inkStrong }]}>{title}</Text>
      {detail !== undefined ? (
        <Text style={[t.type.secondary, styles.detail, { color: t.color.inkMuted }]}>
          {detail}
        </Text>
      ) : null}
    </>
  );
}

/** A row's result, announced as it appears (InlineNotice and InlineError are
 * live regions). */
function OutcomeLine({
  result,
  testID,
}: {
  result: Pick<Settled<unknown>, 'outcome' | 'seq'> | undefined;
  testID: string;
}) {
  if (!result) return null;
  return result.outcome.tone === 'ok' ? (
    <InlineNotice
      message={result.outcome.text}
      tone="pine"
      seq={result.seq}
      testID={`${testID}-done`}
    />
  ) : (
    <InlineError message={result.outcome.text} seq={result.seq} testID={`${testID}-error`} />
  );
}

function MachineRow({
  machine,
  gone,
  first,
  result,
  onResult,
  onChanged,
  onDisconnected,
}: {
  machine: LeftoverMachine;
  /** Off the list since an action here: its name and result, nothing to
   * press. */
  gone: boolean;
  first: boolean;
  result: Settled<LeftoverMachine> | undefined;
  onResult: (outcome: Outcome | null) => void;
  onChanged: () => Promise<void>;
  /** Told when a Disconnect here retired the key. */
  onDisconnected?: () => void;
}) {
  const t = useTheme();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Set synchronously: two taps in one tick both read `busy` as false. */
  const busyRef = useRef(false);
  const actionable =
    !gone && (machine.state === 'connected' || machine.state === 'possible');
  const id = `legacy-machine-${machine.id}`;

  const disconnect = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    onResult(null);
    const outcome = await disconnectMachine(machine.id);
    busyRef.current = false;
    setBusy(false);
    setConfirming(false);
    if (outcome.ok) {
      onResult({ tone: 'ok', text: COPY.disconnected });
      onDisconnected?.();
      await onChanged();
    } else {
      onResult({ tone: 'err', text: outcome.message });
      // A refusal for a possible machine takes it off the list.
      if (machine.state === 'possible') await onChanged();
    }
  };

  return (
    <Row first={first} testID={id}>
      <RowText
        title={machine.name}
        {...(gone ? {} : { detail: COPY.machineState[machine.state] })}
      />
      {actionable && !confirming ? (
        <OutlineButton
          label={COPY.disconnect}
          tone="warning"
          size="compact"
          onPress={() => {
            onResult(null);
            setConfirming(true);
          }}
          disabled={busy}
          testID={`${id}-disconnect`}
          style={styles.action}
        />
      ) : null}
      {actionable && confirming ? (
        <View style={styles.confirm}>
          <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
            {COPY.disconnectQuestion}
          </Text>
          <View style={styles.actions}>
            <OutlineButton
              label={COPY.disconnect}
              tone="warning"
              size="compact"
              onPress={() => void disconnect()}
              disabled={busy}
              testID={`${id}-confirm`}
            />
            <TextAction
              label={COPY.notNow}
              onPress={() => setConfirming(false)}
              disabled={busy}
              testID={`${id}-cancel`}
            />
          </View>
        </View>
      ) : null}
      <OutcomeLine result={result} testID={id} />
    </Row>
  );
}

function SharingRow({
  agent,
  gone,
  first,
  result,
  onResult,
  onChanged,
}: {
  agent: LeftoverSharing;
  /** Off the list since its sharing stopped: its name and result only. */
  gone: boolean;
  first: boolean;
  result: Settled<LeftoverSharing> | undefined;
  onResult: (outcome: Outcome | null) => void;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  /** Set synchronously: two taps in one tick both read `busy` as false. */
  const busyRef = useRef(false);
  const id = `legacy-sharing-${agent.id}`;

  const stop = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    onResult(null);
    const outcome = await stopSharing(agent.id);
    busyRef.current = false;
    setBusy(false);
    if (outcome.ok) {
      onResult({ tone: 'ok', text: STOP_SHARING_COPY.done });
      await onChanged();
    } else {
      onResult({ tone: 'err', text: outcome.message });
    }
  };

  return (
    <Row first={first} testID={id}>
      <RowText title={agent.name} {...(gone ? {} : { detail: COPY.sharingState })} />
      {gone ? null : (
        <View style={styles.actions}>
          <TextAction
            label={COPY.stopSharing}
            onPress={() => void stop()}
            disabled={busy}
            testID={`${id}-stop`}
          />
        </View>
      )}
      <OutcomeLine result={result} testID={id} />
    </Row>
  );
}

function PromptRow({
  prompt,
  first,
  onChanged,
}: {
  prompt: LeftoverPrompt;
  first: boolean;
  onChanged: () => Promise<void>;
}) {
  const t = useTheme();
  const [shown, setShown] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(0);
  const [failed, setFailed] = useState(false);
  const id = `legacy-prompt-${prompt.id}`;
  return (
    <Row first={first} testID={id}>
      <RowText title={prompt.name} detail={COPY.promptFor(prompt.forName)} />
      {shown ? (
        <Text
          selectable
          style={[t.type.body, styles.prompt, { color: t.color.inkBody }]}
          testID={`${id}-text`}
        >
          {prompt.prompt}
        </Text>
      ) : null}
      {confirming ? (
        <View style={styles.confirm}>
          <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
            {COPY.deleteQuestion}
          </Text>
          <View style={styles.actions}>
            <TextAction
              label={COPY.delete}
              tone="danger"
              onPress={() => {
                setFailed(false);
                void deleteSavedPrompt(prompt.id).then(async ok => {
                  setConfirming(false);
                  if (ok) await onChanged();
                  else setFailed(true);
                });
              }}
              testID={`${id}-confirm`}
            />
            <TextAction
              label={COPY.notNow}
              onPress={() => setConfirming(false)}
              testID={`${id}-cancel`}
            />
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          <TextAction
            label={shown ? COPY.hide : COPY.show}
            onPress={() => setShown(v => !v)}
            testID={`${id}-show`}
          />
          <TextAction
            label={COPY.copy}
            onPress={() => {
              copySavedPrompt(prompt.prompt);
              setCopied(n => n + 1);
            }}
            testID={`${id}-copy`}
          />
          <TextAction
            label={COPY.delete}
            tone="danger"
            onPress={() => {
              setFailed(false);
              setConfirming(true);
            }}
            testID={`${id}-delete`}
          />
        </View>
      )}
      {copied > 0 ? (
        <InlineNotice message={COPY.copied} tone="pine" seq={copied} testID={`${id}-copied`} />
      ) : null}
      {failed ? <InlineError message={VAULT.removeFailed} testID={`${id}-error`} /> : null}
    </Row>
  );
}

/**
 * Shown in the delete area when the server refused to delete the account
 * because it still has machines (`409 crew_not_empty`). It lists the
 * machines this device recorded, with "Disconnect all", and under them the
 * contacts that may be machines, each with its own Disconnect and never
 * inside "Disconnect all". A linked device's machines are not listed: they
 * belong to that device's account and do not hold this one's deletion.
 *
 * "Disconnect all" first says what it does and to how many, and acts only
 * once that is confirmed. A run that has retired the listed machines says
 * exactly that and asks for another try at deleting; it never says every
 * machine is gone. When the list holds nothing to disconnect at a refusal,
 * the first one included, it says where a machine this list cannot show is
 * retired. `refusals` counts the refusals while the panel has been open (1
 * the first time); a disconnect made here since the latest one is what
 * turns that advice into "try again". The existing code-gated Delete stays
 * the only way to delete: nothing here deletes the account.
 */
export function MachineDeletionPanel({
  serverCount,
  lockOn,
  refusals,
  onAllDisconnected,
}: {
  /** How many machines the server counted in its latest refusal, or null. */
  serverCount: number | null;
  /** App Lock guards the delete, so deleting again needs the code. */
  lockOn: boolean;
  refusals: number;
  onAllDisconnected?: () => void;
}) {
  const t = useTheme();
  const [left, setLeft] = useState<Leftovers | null>(null);
  const [failedToLoad, setFailedToLoad] = useState(false);
  const [progress, setProgress] = useState<ReadonlyMap<string, MachineProgress>>(
    () => new Map(),
  );
  const [running, setRunning] = useState(false);
  /** Set synchronously: two taps in one tick must start one run. */
  const runningRef = useRef(false);
  /** The "Disconnect all" confirmation is open. */
  const [asking, setAsking] = useState(false);
  /** Bumped when a run could not start because the records could not be
   * read; 0 while there is nothing to say. */
  const [runFailed, setRunFailed] = useState(0);
  /** The refusal count when a disconnect made here last retired a key. */
  const [actedAt, setActedAt] = useState<number | null>(null);
  const refusalsNow = useRef(refusals);
  refusalsNow.current = refusals;
  /** Every machine this panel has shown, so a row stays (with its outcome)
   * after the reload that follows a disconnect. */
  const [shown, setShown] = useState<{
    recorded: readonly string[];
    possible: readonly string[];
  }>({ recorded: [], possible: [] });
  const [possibleResults, reportPossible] = useSettled<LeftoverMachine>();
  const alive = useRef(true);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Leaving the panel ends a run, a wait included.
      stop.current?.abort();
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await loadLeftovers();
      if (!alive.current) return;
      setLeft(next);
      setFailedToLoad(false);
      setShown(prev => {
        const recorded = new Set(prev.recorded);
        const possible = new Set(prev.possible);
        for (const machine of next.machines) {
          if (machine.state === 'connected' && !possible.has(machine.id)) {
            recorded.add(machine.id);
          }
          if (machine.state === 'possible') possible.add(machine.id);
        }
        return { recorded: [...recorded], possible: [...possible] };
      });
    } catch {
      if (alive.current) setFailedToLoad(true);
    }
  }, []);

  // Read again on every refusal: the list is what the next attempt is
  // judged against.
  useEffect(() => {
    void load();
  }, [load, refusals]);

  const markActed = useCallback(() => {
    setActedAt(refusalsNow.current);
  }, []);

  const current = new Map((left?.machines ?? []).map(m => [m.id, m]));
  const recordedRows = shown.recorded
    .map(id => current.get(id))
    .filter((m): m is LeftoverMachine => m !== undefined);
  const possibleRows = withSettled(
    shown.possible
      .map(id => current.get(id))
      .filter((m): m is LeftoverMachine => m !== undefined),
    possibleResults,
  );
  const stillConnected = recordedRows.filter(m => m.state === 'connected');
  const undecided = possibleRows.filter(r => !r.gone && r.row.state === 'possible');
  /** A disconnect made here retired a key since the latest refusal. */
  const acted = actedAt !== null && actedAt === refusals;
  const done = acted && stillConnected.length === 0 && !running;
  const unseen =
    left !== null &&
    stillConnected.length === 0 &&
    undecided.length === 0 &&
    !running &&
    !acted;

  const disconnectAll = async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setAsking(false);
    setRunFailed(0);
    setRunning(true);
    const controller = new AbortController();
    stop.current = controller;
    let completed = false;
    try {
      const result = await disconnectAllMachines((id, next) => {
        if (!alive.current) return;
        setProgress(prev => new Map(prev).set(id, next));
      }, controller.signal);
      completed = true;
      if (result.disconnected.length > 0) markActed();
    } catch {
      // The records could not be read, so no machine was tried; the button
      // is offered again.
      if (alive.current) setRunFailed(n => n + 1);
    } finally {
      runningRef.current = false;
      if (alive.current) setRunning(false);
    }
    if (!alive.current) return;
    await load();
    if (completed && alive.current && !controller.signal.aborted) onAllDisconnected?.();
  };

  const stateLine = (machine: LeftoverMachine): string => {
    const now = progress.get(machine.id);
    if (machine.state === 'disconnected') return MACHINE_DELETION_COPY.state.disconnected;
    if (!now) return MACHINE_DELETION_COPY.state.connected;
    switch (now.state) {
      case 'disconnecting':
        return MACHINE_DELETION_COPY.state.disconnecting;
      case 'disconnected':
        return MACHINE_DELETION_COPY.state.disconnected;
      case 'waiting':
        return MACHINE_DELETION_COPY.state.waiting(now.seconds);
      case 'failed':
        return MACHINE_DELETION_COPY.state.connected;
    }
  };

  return (
    <View style={styles.panel} testID="machine-deletion-panel">
      <Text
        accessibilityRole="header"
        style={[t.type.bodyStrong, { color: t.color.inkStrong }]}
      >
        {MACHINE_DELETION_COPY.title}
      </Text>
      <Text style={[t.type.compactBody, styles.detail, { color: t.color.inkBody }]}>
        {MACHINE_DELETION_COPY.line}
      </Text>
      {failedToLoad ? (
        <InlineError message={COPY.loadFailed} testID="machine-deletion-load-error" />
      ) : null}

      {recordedRows.map(machine => {
        const now = progress.get(machine.id);
        return (
          <View key={machine.id} style={styles.panelRow} testID={`deletion-machine-${machine.id}`}>
            <RowText title={machine.name} detail={stateLine(machine)} />
            {now?.state === 'failed' && machine.state === 'connected' ? (
              <InlineError message={now.message} testID={`deletion-machine-${machine.id}-error`} />
            ) : null}
          </View>
        );
      })}
      {stillConnected.length > 0 && !asking ? (
        <OutlineButton
          label={MACHINE_DELETION_COPY.disconnectAll}
          tone="warning"
          size="compact"
          onPress={() => {
            setRunFailed(0);
            setAsking(true);
          }}
          disabled={running}
          testID="machine-deletion-all"
          style={styles.action}
        />
      ) : null}
      {stillConnected.length > 0 && asking ? (
        <View style={styles.confirm} testID="machine-deletion-all-ask">
          <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
            {MACHINE_DELETION_COPY.retireStatement(stillConnected.length)}
          </Text>
          <View style={styles.actions}>
            <OutlineButton
              label={MACHINE_DELETION_COPY.retireConfirm(stillConnected.length)}
              tone="warning"
              size="compact"
              onPress={() => void disconnectAll()}
              disabled={running}
              testID="machine-deletion-all-confirm"
            />
            <TextAction
              label={MACHINE_DELETION_COPY.notNow}
              onPress={() => setAsking(false)}
              disabled={running}
              testID="machine-deletion-all-cancel"
            />
          </View>
        </View>
      ) : null}
      {runFailed > 0 ? (
        <InlineError
          message={COPY.loadFailed}
          seq={runFailed}
          testID="machine-deletion-run-error"
        />
      ) : null}
      {done ? (
        <InlineNotice
          message={lockOn ? MACHINE_DELETION_COPY.doneLockOn : MACHINE_DELETION_COPY.doneLockOff}
          tone="pine"
          testID="machine-deletion-done"
        />
      ) : null}

      {possibleRows.map(({ row: machine, gone }, i) => (
        <MachineRow
          key={machine.id}
          machine={machine}
          gone={gone}
          first={i === 0 && recordedRows.length === 0}
          result={possibleResults.get(machine.id)}
          onResult={outcome => reportPossible(machine, outcome)}
          onChanged={load}
          onDisconnected={markActed}
        />
      ))}

      {unseen ? (
        <Text
          style={[t.type.compactBody, styles.detail, { color: t.color.inkBody }]}
          testID="machine-deletion-unseen"
        >
          {serverCount !== null
            ? MACHINE_DELETION_COPY.unseenCounted(serverCount)
            : MACHINE_DELETION_COPY.unseenUncounted}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { marginTop: 16 },
  panelRow: { paddingVertical: 8 },
  lead: { marginTop: 24, marginBottom: 4 },
  /** A row's body is a column: its words, then its actions and result. */
  rowBody: { flexDirection: 'column', alignItems: 'stretch' },
  detail: { marginTop: 2 },
  prompt: { marginTop: 8 },
  action: { marginTop: 8, alignSelf: 'flex-start' },
  confirm: { marginTop: 8, gap: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4, marginLeft: -12 },
});
