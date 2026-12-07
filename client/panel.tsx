import { type PluginWorkspacePanelProps, useAgent, useAgents, usePaseo, useRpc, useWorkspace } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { type AgentAssessment, readCheckingSince, readFleetReport, ROLE_KEY, SUPERVISED_WORKSPACE_KEY, SUPERVISOR_ROLE } from "../shared/fleet";
import { checkFleetRpc } from "../shared/rpc";
import { CLEAR_OBJECTIVE_PATCH, type AskKind, evidenceOf, type NorthStarState, objectivePatch, type PastObjective, readState } from "../shared/state";
import { answerDecision, answerPrompt, type Decision, openDecisions, readDecisions } from "../shared/decisions";
import { askAgent, remindAgent, saveObjective } from "./objective";

const MAX_CRITERIA = 5;

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
type AgentRef = import("@getpaseo/plugin/client").AgentRef;

/** One tab per workspace: every agent's objective, one status and the supervisor's assessment. */
export function NorthStarPanel({ workspaceId, theme, layout, navigation }: PluginWorkspacePanelProps) {
  const c = theme.colors;
  const toast = useToast();
  const checkFleet = useRpc(checkFleetRpc);
  const [checking, setChecking] = useState(false);
  const agents: readonly AgentRef[] = useAgents({
    where: (a) => a.workspaceId === workspaceId && !a.background,
    orderBy: ["createdAt", "asc"],
    groupBy: undefined,
  });
  const report = useWorkspace(workspaceId, (w) => readFleetReport(w.metadata));
  const checkingSince = useWorkspace(workspaceId, (w) => readCheckingSince(w.metadata, Date.now()));
  const supervising = checking || checkingSince !== null;
  const supervisorId = useAgents({
    where: (a) => a.metadata[ROLE_KEY] === SUPERVISOR_ROLE && a.metadata[SUPERVISED_WORKSPACE_KEY] === workspaceId && a.status !== "closed",
    orderBy: ["createdAt", "desc"],
    groupBy: undefined,
  })[0]?.id;
  const openAgent = navigation === undefined ? null : (agentId: string) => navigation.openAgent({ agentId });

  async function check() {
    setChecking(true);
    try {
      await checkFleet({ workspaceId });
      toast.show("Supervisor started");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 14 : 24, alignItems: "center" }}
    >
      <View style={{ width: "100%", maxWidth: 720, gap: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ color: c.foreground, fontSize: 17, fontWeight: "600" }}>North star</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {openAgent !== null && supervisorId !== undefined ? (
              <SecondaryButton icon="Eye" label="Open supervisor" onPress={() => openAgent(supervisorId)} c={c} />
            ) : null}
            <SecondaryButton icon="RefreshCw" label={supervising ? "Checking…" : "Check now"} disabled={supervising} onPress={() => void check()} c={c} />
          </View>
        </View>
        {supervising ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 10, borderWidth: 1, borderColor: c.accent, paddingHorizontal: 14, paddingVertical: 10 }}>
            <ActivityIndicator size="small" color={c.accent} />
            <Text style={{ color: c.foreground, fontSize: 13, flex: 1 }}>
              Supervisor is reading each agent's objective and recent work
              {checkingSince !== null ? ` · started ${ago(checkingSince)}` : ""}. Usually 1-2 minutes.
            </Text>
          </View>
        ) : null}
        {report !== null ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 19, marginTop: -4 }}>
            {report.summary} <Text style={{ color: c.foregroundMuted, opacity: 0.7 }}>· {ago(report.checkedAt)}</Text>
          </Text>
        ) : null}

        {agents.length === 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 14 }}>No agents in this workspace.</Text>
        ) : (
          agents.map((ref) => (
            <AgentCard
              key={ref.id}
              agentRef={ref}
              assessment={report?.agents.find((a) => a.agentId === ref.id) ?? null}
              checkedAt={report?.checkedAt ?? null}
              openAgent={openAgent}
              c={c}
            />
          ))
        )}
      </View>
    </ScrollView>
  );
}

function AgentCard({
  agentRef,
  assessment,
  checkedAt,
  openAgent,
  c,
}: {
  agentRef: AgentRef;
  assessment: AgentAssessment | null;
  checkedAt: string | null;
  openAgent: ((agentId: string) => void) | null;
  c: Colors;
}) {
  const paseo = usePaseo();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [asked, setAsked] = useState(false);
  const [completing, setCompleting] = useState(false);
  const agent = useAgent(agentRef, (a) => ({
    title: a.title,
    status: a.status,
    attentionReason: a.attentionReason,
    metadata: a.metadata,
  }));
  if (agent === null) return null;
  const state = readState(agent.metadata);
  const decisions = readDecisions(agent.metadata);
  const pending = openDecisions(decisions);
  const status = statusOf(agent.status, agent.attentionReason, state, assessment, pending.length);
  const hasObjective = state.objective !== undefined;

  async function ask(kind: AskKind) {
    try {
      await askAgent(paseo, agentRef.id, kind);
      setAsked(true);
      toast.show(agent?.status === "running" ? "Queued for the agent after its current turn" : "Asked the agent");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function remind() {
    if (agent === null) return;
    try {
      await remindAgent(paseo, agentRef.id, agent.status, state);
      toast.show(agent.status === "running" ? "Reminder sent into the current turn" : "Reminder sent");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function complete() {
    setCompleting(true);
    try {
      await askAgent(paseo, agentRef.id, "complete");
      toast.show("Asked the agent to verify the criteria and complete the objective");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setCompleting(false);
    }
  }

  return (
    <View style={{ borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, borderRadius: 12, padding: 16, gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>
          {agent.title ?? agentRef.id.slice(0, 8)}
        </Text>
        <StatusPill status={status} c={c} />
      </View>

      {pending.map((decision) => (
        <DecisionCard key={decision.id} agentId={agentRef.id} decision={decision} decisions={decisions} c={c} />
      ))}

      {editing ? (
        <EditForm agentId={agentRef.id} status={agent.status} state={state} c={c} onDone={() => setEditing(false)} />
      ) : hasObjective ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: 16, lineHeight: 23, fontWeight: "600" }}>{state.objective}</Text>
          {(state.criteria ?? []).map((criterion, index) => (
            <Criterion key={index} text={criterion} evidence={evidenceOf(state, index)} c={c} />
          ))}
        </View>
      ) : (
        <Text style={{ color: c.foregroundMuted, fontSize: 14, lineHeight: 20 }}>
          {asked
            ? "The agent is writing its objective from the conversation…"
            : "No objective recorded. The agent can write one from its own conversation."}
        </Text>
      )}

      {!editing && hasObjective && assessment !== null && assessment.progress !== null ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: c.surface2 }}>
            <View style={{ width: `${assessment.progress}%`, height: 5, borderRadius: 3, backgroundColor: toneColor(status.tone, c) }} />
          </View>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, minWidth: 34, textAlign: "right" }}>{assessment.progress}%</Text>
        </View>
      ) : null}

      {!editing && hasObjective ? <Direction assessment={assessment} checkedAt={checkedAt} c={c} /> : null}

      {!editing ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 12 }}>
          {hasObjective ? (
            <>
              <PrimaryButton icon="CircleCheck" label={completing ? "Asking…" : "Complete"} disabled={completing} onPress={() => void complete()} c={c} />
              <SecondaryButton icon="BellRing" label="Remind" onPress={() => void remind()} c={c} />
              <SecondaryButton icon="Sparkles" label={asked ? "Asked" : "Revise with agent"} disabled={asked} onPress={() => void ask("revise")} c={c} />
              <SecondaryButton icon="Pencil" label="Edit" onPress={() => setEditing(true)} c={c} />
            </>
          ) : (
            <>
              <PrimaryButton icon="Sparkles" label={asked ? "Asked" : "Ask agent to set objective"} disabled={asked} onPress={() => void ask("set")} c={c} />
              <LinkButton label="Write it myself" onPress={() => setEditing(true)} c={c} />
            </>
          )}
          {openAgent !== null ? <LinkButton icon="MessageSquare" label="Open agent" onPress={() => openAgent(agentRef.id)} c={c} /> : null}
        </View>
      ) : null}

      {!editing && hasObjective && state.history.length > 0 ?<History history={state.history} c={c} /> : null}
    </View>
  );
}

/** Whether the agent's current work heads toward its objective, as the supervisor last judged it. */
function Direction({ assessment, checkedAt, c }: { assessment: AgentAssessment | null; checkedAt: string | null; c: Colors }) {
  if (assessment === null || assessment.onTrack === null) {
    return (
      <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        Not checked against its objective yet. Press Check now.
      </Text>
    );
  }
  const color = assessment.onTrack ? c.statusSuccess : c.statusWarning;
  return (
    <View style={{ flexDirection: "row", gap: 9, alignItems: "flex-start", backgroundColor: c.surface0, borderRadius: 8, padding: 10 }}>
      <View style={{ paddingTop: 1 }}>
        <Icon name={assessment.onTrack ? "Navigation" : "TriangleAlert"} size={14} color={color} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color, fontSize: 12, fontWeight: "600" }}>
          {assessment.onTrack ? "On track" : "Off track"}
          <Text style={{ color: c.foregroundMuted, fontWeight: "400" }}>
            {checkedAt !== null ? ` · checked ${ago(checkedAt)}` : ""}
            {assessment.action !== null ? ` · supervisor sent ${assessment.action}` : ""}
          </Text>
        </Text>
        <Text style={{ color: c.foreground, opacity: 0.85, fontSize: 13, lineHeight: 18 }}>{assessment.note}</Text>
      </View>
    </View>
  );
}

/** One open question from the agent. Answering records it on the agent and tells the agent. */
function DecisionCard({ agentId, decision, decisions, c }: { agentId: string; decision: Decision; decisions: readonly Decision[]; c: Colors }) {
  const paseo = usePaseo();
  const toast = useToast();
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);

  async function answer(text: string) {
    setBusy(true);
    try {
      const ref = paseo.agents.ref(agentId);
      await ref.setMetadata(answerDecision(decisions, decision.id, text, new Date().toISOString()));
      await ref.send(answerPrompt(decision, text), { activeTurnBehavior: "queue" });
      toast.show("Answer recorded and sent to the agent");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }

  return (
    <View style={{ borderWidth: 1, borderColor: c.statusWarning, borderRadius: 10, padding: 14, gap: 10, backgroundColor: c.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name="MessageCircleQuestion" size={14} color={c.statusWarning} />
        <Text style={{ color: c.statusWarning, fontSize: 11, fontWeight: "600", letterSpacing: 0.6 }}>NEEDS YOUR DECISION</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, marginLeft: "auto" }}>{ago(decision.askedAt)}</Text>
      </View>
      <Text style={{ color: c.foreground, fontSize: 15, lineHeight: 21, fontWeight: "600" }}>{decision.question}</Text>
      {decision.context.length > 0 ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{decision.context}</Text>
      ) : null}
      {decision.options.map((option, index) => (
        <Pressable
          key={index}
          accessibilityRole="button"
          disabled={busy}
          onPress={() => void answer(option.label)}
          style={{ borderWidth: 1, borderColor: index === 0 ? c.accent : c.border, borderRadius: 8, padding: 10, gap: 2, opacity: busy ? 0.5 : 1 }}
        >
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{option.label}</Text>
          {option.consequence.length > 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{option.consequence}</Text>
          ) : null}
        </Pressable>
      ))}
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <TextInput
          value={other}
          onChangeText={setOther}
          editable={!busy}
          placeholder="Or answer in your own words"
          placeholderTextColor={c.foregroundMuted}
          style={{ flex: 1, color: c.foreground, backgroundColor: c.surface1, borderColor: c.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 13 }}
        />
        <SecondaryButton icon="Send" label="Send" disabled={busy || other.trim().length === 0} onPress={() => void answer(other.trim())} c={c} />
      </View>
    </View>
  );
}

/** A done-criterion: green with its evidence once met, an empty circle while open. */
function Criterion({ text, evidence, c }: { text: string; evidence: string | null; c: Colors }) {
  const met = evidence !== null;
  return (
    <View style={{ flexDirection: "row", gap: 9, alignItems: "flex-start" }}>
      <View style={{ paddingTop: 3 }}>
        <Icon name={met ? "CircleCheck" : "Circle"} size={13} color={met ? c.statusSuccess : c.foregroundMuted} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: c.foreground, opacity: 0.85, fontSize: 13, lineHeight: 19 }}>{text}</Text>
        {met ? <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{evidence}</Text> : null}
      </View>
    </View>
  );
}

function History({ history, c }: { history: readonly PastObjective[]; c: Colors }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      <Pressable accessibilityRole="button" onPress={() => setOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={13} color={c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {history.length} past objective{history.length > 1 ? "s" : ""}
        </Text>
      </Pressable>
      {open
        ? history.map((past, index) => (
            <View key={index} style={{ flexDirection: "row", gap: 9, alignItems: "flex-start", paddingLeft: 4 }}>
              <View style={{ paddingTop: 2 }}>
                <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: c.foreground, opacity: 0.8, fontSize: 13, lineHeight: 18 }}>{past.objective}</Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>completed {ago(past.completedAt)}</Text>
                {past.criteria.map((criterion, i) => (
                  <Criterion key={i} text={criterion} evidence={past.evidence[i] ?? null} c={c} />
                ))}
              </View>
            </View>
          ))
        : null}
    </View>
  );
}

type Tone = "success" | "warning" | "danger" | "muted" | "accent";
interface Status {
  key: string;
  label: string;
  icon: string;
  tone: Tone;
}

/** One status: live facts first, then the supervisor's judgment. "Done" needs an objective. */
function statusOf(status: string, attentionReason: string | null, state: NorthStarState, assessment: AgentAssessment | null, pendingDecisions: number): Status {
  if (attentionReason === "permission") return { key: "blocked", label: "Waiting on you", icon: "Hand", tone: "warning" };
  if (pendingDecisions > 0) {
    return { key: "decision", label: pendingDecisions > 1 ? `${pendingDecisions} decisions` : "Needs decision", icon: "MessageCircleQuestion", tone: "warning" };
  }
  if (status === "error") return { key: "failed", label: "Failed", icon: "CircleAlert", tone: "danger" };
  if (status === "running") return { key: "working", label: "Working", icon: "Loader", tone: "accent" };
  if (state.nudges > 0) return { key: "drifting", label: "Drifting", icon: "Compass", tone: "warning" };
  switch (assessment?.state) {
    case "stuck":
      return { key: "stuck", label: "Stuck", icon: "CirclePause", tone: "warning" };
    case "drifting":
      return { key: "drifting", label: "Drifting", icon: "Compass", tone: "warning" };
    case "done":
      if (state.objective !== undefined) return { key: "done", label: "Done", icon: "CircleCheck", tone: "success" };
      break;
    default:
      break;
  }
  return { key: "idle", label: "Idle", icon: "Pause", tone: "muted" };
}

function StatusPill({ status, c }: { status: Status; c: Colors }) {
  const color = toneColor(status.tone, c);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderColor: color, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 }}>
      <Icon name={status.icon} size={12} color={color} />
      <Text style={{ color, fontSize: 12, fontWeight: "600" }}>{status.label}</Text>
    </View>
  );
}

function EditForm({ agentId, status, state, c, onDone }: { agentId: string; status: string; state: NorthStarState; c: Colors; onDone(): void }) {
  const paseo = usePaseo();
  const toast = useToast();
  const [objective, setObjective] = useState(state.objective ?? "");
  const [criteria, setCriteria] = useState<string[]>(state.criteria !== undefined && state.criteria.length > 0 ? state.criteria : [""]);
  const [busy, setBusy] = useState(false);

  const cleanCriteria = criteria.map((line) => line.trim()).filter((line) => line.length > 0);
  const canSave = !busy && objective.trim().length > 0 && cleanCriteria.length > 0;
  const field = {
    color: c.foreground,
    backgroundColor: c.surface0,
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  };

  async function save() {
    setBusy(true);
    try {
      const result = await saveObjective(paseo, agentId, status, objectivePatch(objective.trim(), cleanCriteria));
      toast.show(result === "applied" ? "Objective saved" : "Objective saved. The agent gets it in its prompt after this turn.");
      onDone();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <SectionLabel c={c}>OBJECTIVE</SectionLabel>
      <TextInput
        value={objective}
        onChangeText={setObjective}
        multiline
        autoFocus
        editable={!busy}
        placeholder="What the user wants, in one sentence"
        placeholderTextColor={c.foregroundMuted}
        style={{ ...field, fontSize: 15, lineHeight: 21, minHeight: 64, textAlignVertical: "top" }}
      />
      <SectionLabel c={c}>DONE WHEN</SectionLabel>
      {criteria.map((line, index) => (
        <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <TextInput
            value={line}
            onChangeText={(text) => setCriteria((list) => list.map((item, i) => (i === index ? text : item)))}
            editable={!busy}
            placeholder="A checkable result, e.g. the e2e login test passes"
            placeholderTextColor={c.foregroundMuted}
            style={{ ...field, flex: 1, fontSize: 13 }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Remove criterion"
            disabled={busy || criteria.length === 1}
            onPress={() => setCriteria((list) => list.filter((_, i) => i !== index))}
            style={{ padding: 6, opacity: criteria.length === 1 ? 0.3 : 1 }}
          >
            <Icon name="X" size={15} color={c.foregroundMuted} />
          </Pressable>
        </View>
      ))}
      {criteria.length < MAX_CRITERIA ? (
        <LinkButton icon="Plus" label="Add criterion" accent onPress={() => setCriteria((list) => [...list, ""])} c={c} />
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <PrimaryButton label={busy ? "Saving…" : "Save"} disabled={!canSave} onPress={() => void save()} c={c} />
        <LinkButton label="Cancel" onPress={onDone} c={c} />
        {state.objective !== undefined ? (
          <View style={{ marginLeft: "auto" }}>
            <LinkButton
              icon="Trash2"
              label="Remove objective"
              onPress={() => void saveObjective(paseo, agentId, status, CLEAR_OBJECTIVE_PATCH).then(onDone)}
              c={c}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

function toneColor(tone: Tone, c: Colors): string {
  switch (tone) {
    case "success":
      return c.statusSuccess;
    case "warning":
      return c.statusWarning;
    case "danger":
      return c.statusDanger;
    case "accent":
      return c.accent;
    case "muted":
      return c.foregroundMuted;
  }
}

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

function SectionLabel({ c, children }: { c: Colors; children: ReactNode }) {
  return <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", letterSpacing: 0.8 }}>{children}</Text>;
}

interface ButtonProps {
  label: string;
  icon?: string;
  disabled?: boolean;
  onPress(): void;
  c: Colors;
}

function PrimaryButton({ label, icon, disabled = false, onPress, c }: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: 7, backgroundColor: c.accent, opacity: disabled ? 0.45 : 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8 }}
    >
      {icon !== undefined ? <Icon name={icon} size={14} color={c.accentForeground} /> : null}
      <Text style={{ color: c.accentForeground, fontSize: 13, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

function SecondaryButton({ label, icon, disabled = false, onPress, c }: ButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0, opacity: disabled ? 0.45 : 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7 }}
    >
      {icon !== undefined ? <Icon name={icon} size={13} color={c.foreground} /> : null}
      <Text style={{ color: c.foreground, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

function LinkButton({ label, icon, accent = false, onPress, c }: ButtonProps & { accent?: boolean }) {
  const color = accent ? c.accent : c.foregroundMuted;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6, paddingHorizontal: 4 }}>
      {icon !== undefined ? <Icon name={icon} size={13} color={color} /> : null}
      <Text style={{ color, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}
