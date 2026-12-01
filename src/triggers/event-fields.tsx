/* oxlint-disable eslint-plugin-react-perf/jsx-no-new-function-as-prop -- event controls bind their own configuration */
import { useServerFn } from "@tanstack/react-start";
import { useMemo } from "react";

import { Combobox, MultiCombobox, type ComboboxOption } from "../components/app/combobox.js";
import { FailureAlert } from "../components/app/failure-alert.js";
import { CheckboxField } from "../components/app/checkbox-field.js";
import { FormField } from "../components/app/form-field.js";
import { useSnapshotQuery } from "../queries/index.js";
import { eventDefinition, type QualifierKey } from "./configuration/events.js";
import type { TriggerFieldErrors, TriggerFormValue } from "./configuration/editor.js";
import {
  hasChannelPicker,
  isChatFormEvent,
  isReactionEvent,
} from "./configuration/chat-filters.js";
import { isOrbitTaskFormEvent } from "./configuration/orbit-task-filters.js";
import type { DiscordChannelSummary } from "../providers/discord/client.js";
import type {
  OrbitLabelSummary,
  OrbitMemberSummary,
  OrbitProjectSummary,
  OrbitStatusSummary,
} from "../providers/orbit/client.js";
import { discordChannels, orbitProjectOptions, orbitWorkspaceOptions } from "./functions.js";
import { ScheduleFields } from "./schedule/fields.js";

const EMPTY_LIST: readonly string[] = [];
const ANY_ORBIT_PROJECT_OPTION: ComboboxOption = {
  value: "",
  label: "Any project",
  detail: "Listen across every project in this workspace",
};

/** Source-specific controls live behind the event form boundary. */
export function EventFields({
  organizationSlug,
  value,
  errors,
  onChange,
}: {
  organizationSlug: string;
  value: TriggerFormValue;
  errors: TriggerFieldErrors;
  onChange: (value: TriggerFormValue) => void;
}) {
  const updateQualifier = (key: QualifierKey, next: string) => {
    if (next === "") {
      const { [key]: _removed, ...rest } = value.qualifiers;
      onChange({ ...value, qualifiers: rest });
      return;
    }
    onChange({ ...value, qualifiers: { ...value.qualifiers, [key]: next } });
  };
  const orbitTask = isOrbitTaskFormEvent(value.event);
  return (
    <>
      <ScheduleFields
        event={value.event}
        value={value.recurrence}
        error={errors.recurrence}
        onChange={(recurrence) => onChange({ ...value, recurrence })}
      />
      {value.event === "manual.run" ? <ManualMcpFields value={value} onChange={onChange} /> : null}
      {isReactionEvent(value.event) ? (
        <FormField
          id="trigger-chat-emojis"
          name="emojis"
          label="Emojis"
          description={
            value.event.startsWith("telegram.")
              ? "Reactions that start a run, separated by spaces or commas. Telegram sends reactions only to a bot that is a group administrator. Reactions from bots are ignored."
              : "Reactions that start a run, separated by spaces or commas: a Unicode emoji, or a custom emoji's name or ID. Reactions from bots, Hub's own included, are ignored."
          }
          kind="text"
          placeholder="🤖"
          value={value.emojis ?? ""}
          onChange={(emojis) => {
            const { emojis: _previous, ...rest } = value;
            onChange(emojis === "" ? rest : { ...rest, emojis });
          }}
          required
          {...(errors.emojis === undefined ? {} : { error: errors.emojis })}
        />
      ) : null}
      {hasChannelPicker(value.event) ? (
        <DiscordChannelField
          organizationSlug={organizationSlug}
          connection={value.connection}
          channels={value.channels ?? EMPTY_LIST}
          onChange={(channels) => {
            const { channels: _previous, ...rest } = value;
            onChange(channels.length === 0 ? rest : { ...rest, channels });
          }}
        />
      ) : null}
      {isChatFormEvent(value.event) ? (
        <CheckboxField
          id="trigger-chat-thread-messages"
          label={
            value.event.startsWith("telegram.")
              ? "Continue in replies and topics without a mention"
              : "Continue in threads without a mention"
          }
          description={threadMessagesDescription(value.event)}
          checked={value.threadMessages === true}
          onChange={(checked) => {
            const { threadMessages: _previous, ...rest } = value;
            onChange(checked ? { ...rest, threadMessages: true } : rest);
          }}
        />
      ) : null}
      {orbitTask ? (
        <OrbitTaskFields
          organizationSlug={organizationSlug}
          value={value}
          errors={errors}
          onChange={onChange}
        />
      ) : null}
      {eventDefinition(value.event).qualifiers.map((qualifier) => {
        if (orbitTask && qualifier.key === "project") return null;
        const error = errors[`qualifiers.${qualifier.key}`];
        return (
          <FormField
            key={qualifier.key}
            id={`trigger-qualifier-${qualifier.key}`}
            name={qualifier.key}
            label={qualifier.label}
            description={qualifier.description}
            kind="text"
            value={value.qualifiers[qualifier.key] ?? ""}
            onChange={(next) => updateQualifier(qualifier.key, next)}
            required={qualifier.required}
            {...(error === undefined ? {} : { error })}
          />
        );
      })}
    </>
  );
}

function threadMessagesDescription(event: string): string {
  if (event.startsWith("telegram.")) {
    return "In a reply chain or topic this trigger's agent is working in, any message from an allowed user continues that agent. In a group, Telegram sends such messages only to an administrator bot or one with privacy mode off.";
  }
  if (event.startsWith("orbit.")) {
    return "In an Orbit thread this trigger's agent is working in, any message from an allowed user continues that agent. Elsewhere a message still has to mention the bot.";
  }
  return "In a thread this trigger's agent is working in, any message from an allowed user continues that agent. Elsewhere a message still has to mention the bot.";
}

/** A channel reads as Discord shows it, under its category, and is found by name, category, or ID. */
function channelOption(channel: DiscordChannelSummary): ComboboxOption {
  const option: ComboboxOption = {
    value: channel.id,
    label: `#${channel.name}`,
    keywords: [channel.name, channel.id],
  };
  if (channel.category !== null) {
    option.detail = channel.category;
    option.keywords = [channel.name, channel.id, channel.category];
  }
  return option;
}

/** The channels a Discord mention must arrive in, picked by name from the connected server. */
function DiscordChannelField({
  organizationSlug,
  connection,
  channels,
  onChange,
}: {
  organizationSlug: string;
  connection: string;
  channels: readonly string[];
  onChange: (channels: string[]) => void;
}) {
  const load = useServerFn(discordChannels);
  const query = useSnapshotQuery({
    queryKey: ["discord-channels", organizationSlug, connection],
    enabled: connection !== "",
    queryFn: () => load({ data: { organizationSlug, connectionSlug: connection } }),
  });
  const options = useMemo(() => (query.data ?? []).map(channelOption), [query.data]);
  return (
    <>
      <FormField
        id="trigger-discord-channels"
        label="Channels"
        description="Only mentions in these channels, or in threads under them, start a run. Leave empty to listen in every channel."
      >
        {(control) => (
          <MultiCombobox
            {...control}
            values={channels}
            options={options}
            placeholder={connection === "" ? "Select a connection first" : "Every channel"}
            searchPlaceholder="Search channels…"
            empty="No channels found."
            loading={connection !== "" && query.status === "pending"}
            disabled={connection === ""}
            onChange={onChange}
          />
        )}
      </FormField>
      {query.status === "error" ? (
        <FailureAlert
          title="Channels unavailable"
          error={query.error}
          fallback="Hub couldn't load this Discord server's channels."
          onRetry={query.refetch}
        />
      ) : null}
    </>
  );
}

function orbitProjectOption(project: OrbitProjectSummary): ComboboxOption {
  const label = project.key === null ? project.name : `${project.name} (${project.key})`;
  return {
    value: project.id,
    label,
    identifier: project.id,
    keywords:
      project.key === null ? [project.name, project.id] : [project.name, project.key, project.id],
  };
}

function orbitMemberOption(member: OrbitMemberSummary): ComboboxOption {
  return {
    value: member.id,
    label: member.name,
    identifier: member.id,
    keywords: [member.name, member.id],
  };
}

function orbitStatusOption(status: OrbitStatusSummary): ComboboxOption {
  const category = formatOrbitStatusCategory(status.category);
  return {
    value: status.id,
    label: status.name,
    ...(category === undefined ? {} : { detail: category }),
    identifier: status.id,
    keywords:
      category === undefined ? [status.name, status.id] : [status.name, category, status.id],
  };
}

function orbitLabelOption(label: OrbitLabelSummary): ComboboxOption {
  return {
    value: label.id,
    label: label.name,
    identifier: label.id,
    keywords: [label.name, label.id],
  };
}

function formatOrbitStatusCategory(category: string | null): string | undefined {
  if (category === null || category.length === 0) return undefined;
  return category.charAt(0).toUpperCase() + category.slice(1);
}

function customOrbitProject(typed: string): ComboboxOption | undefined {
  const trimmed = typed.trim();
  if (trimmed.length === 0) return undefined;
  return { value: trimmed, label: trimmed, detail: "Project ID" };
}

function orbitProjectPlaceholder(connection: string, required: boolean): string {
  if (connection === "") return "Select a connection first";
  return required ? "Select a project" : "Any project";
}

function orbitProjectFilterPlaceholder(
  connection: string,
  projectId: string,
  readyLabel: string,
): string {
  if (connection === "") return "Select a connection first";
  if (projectId === "") return "Select a project first";
  return readyLabel;
}

/** Orbit task scope controls: workspace-level project and assignees, plus project-level states and labels. */
function OrbitTaskFields({
  organizationSlug,
  value,
  errors,
  onChange,
}: {
  organizationSlug: string;
  value: TriggerFormValue;
  errors: TriggerFieldErrors;
  onChange: (value: TriggerFormValue) => void;
}) {
  const connection = value.connection;
  const projectId = value.qualifiers.project ?? "";
  const projectQualifier = eventDefinition(value.event).qualifiers.find(
    (qualifier) => qualifier.key === "project",
  );
  const projectRequired = projectQualifier?.required ?? false;
  const projectError = errors["qualifiers.project"];

  const loadWorkspace = useServerFn(orbitWorkspaceOptions);
  const workspaceQuery = useSnapshotQuery({
    queryKey: ["orbit-workspace-options", organizationSlug, connection],
    enabled: connection !== "",
    queryFn: () => loadWorkspace({ data: { organizationSlug, connectionSlug: connection } }),
  });

  const loadProject = useServerFn(orbitProjectOptions);
  const projectQuery = useSnapshotQuery({
    queryKey: ["orbit-project-options", organizationSlug, connection, projectId],
    enabled: connection !== "" && projectId !== "",
    queryFn: () =>
      loadProject({ data: { organizationSlug, connectionSlug: connection, projectId } }),
  });

  const projectOptions = useMemo(() => {
    const listed = (workspaceQuery.data?.projects ?? []).map(orbitProjectOption);
    return projectRequired ? listed : [ANY_ORBIT_PROJECT_OPTION, ...listed];
  }, [workspaceQuery.data?.projects, projectRequired]);

  const memberOptions = useMemo(
    () => (workspaceQuery.data?.members ?? []).map(orbitMemberOption),
    [workspaceQuery.data?.members],
  );
  const statusOptions = useMemo(
    () => (projectQuery.data?.statuses ?? []).map(orbitStatusOption),
    [projectQuery.data?.statuses],
  );
  const labelOptions = useMemo(
    () => (projectQuery.data?.labels ?? []).map(orbitLabelOption),
    [projectQuery.data?.labels],
  );

  const updateProject = (nextProjectId: string) => {
    const { project: _previousProject, ...otherQualifiers } = value.qualifiers;
    const qualifiers =
      nextProjectId === "" ? otherQualifiers : { ...otherQualifiers, project: nextProjectId };
    if (nextProjectId === projectId) {
      onChange({ ...value, qualifiers });
      return;
    }
    // Status and label IDs belong to one Orbit project; clear them when switching projects.
    const { states: _states, labels: _labels, ...rest } = value;
    onChange({ ...rest, qualifiers });
  };

  const updateTaskList = (key: "assignees" | "states" | "labels", next: string[]) => {
    const { [key]: _previous, ...rest } = value;
    onChange(next.length === 0 ? rest : { ...rest, [key]: next });
  };

  const workspaceLoading = connection !== "" && workspaceQuery.status === "pending";
  const projectDisabled = connection === "" || projectId === "";
  const projectLoading = !projectDisabled && projectQuery.status === "pending";

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          id="trigger-qualifier-project"
          label={projectQualifier?.label ?? "Project"}
          description={projectQualifier?.description ?? "Orbit project whose tasks start a run"}
          required={projectRequired}
          {...(projectError === undefined ? {} : { error: projectError })}
        >
          {(control) => (
            <Combobox
              {...control}
              value={projectId}
              options={projectOptions}
              placeholder={orbitProjectPlaceholder(connection, projectRequired)}
              searchPlaceholder="Search projects or paste an ID…"
              empty="No projects found. Paste a project ID to use it."
              loading={workspaceLoading}
              required={projectRequired}
              disabled={connection === ""}
              custom={customOrbitProject}
              onChange={(option) => updateProject(option.value)}
            />
          )}
        </FormField>
        <FormField
          id="trigger-orbit-assignees"
          label="Assignees"
          description={
            value.event === "orbit.task_assigned"
              ? "Only assignments to these workspace members start a run. Leave empty for any assignee."
              : "Only tasks assigned to one of these workspace members match. Leave empty for any assignee."
          }
        >
          {(control) => (
            <MultiCombobox
              {...control}
              values={value.assignees ?? EMPTY_LIST}
              options={memberOptions}
              placeholder={connection === "" ? "Select a connection first" : "Any assignee"}
              searchPlaceholder="Search workspace members…"
              empty="No workspace members found."
              loading={workspaceLoading}
              disabled={connection === ""}
              onChange={(assignees) => updateTaskList("assignees", assignees)}
            />
          )}
        </FormField>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          id="trigger-orbit-states"
          label="States"
          description="Only tasks in these workflow statuses match. Leave empty for any status."
        >
          {(control) => (
            <MultiCombobox
              {...control}
              values={value.states ?? EMPTY_LIST}
              options={statusOptions}
              placeholder={orbitProjectFilterPlaceholder(connection, projectId, "Any status")}
              searchPlaceholder="Search project statuses…"
              empty="No statuses found."
              loading={projectLoading}
              disabled={projectDisabled}
              onChange={(states) => updateTaskList("states", states)}
            />
          )}
        </FormField>
        <FormField
          id="trigger-orbit-labels"
          label="Labels"
          description="Tasks must carry every selected label to match. Leave empty for any label."
        >
          {(control) => (
            <MultiCombobox
              {...control}
              values={value.labels ?? EMPTY_LIST}
              options={labelOptions}
              placeholder={orbitProjectFilterPlaceholder(connection, projectId, "Any label")}
              searchPlaceholder="Search project labels…"
              empty="No labels found."
              loading={projectLoading}
              disabled={projectDisabled}
              onChange={(labels) => updateTaskList("labels", labels)}
            />
          )}
        </FormField>
      </div>
      {workspaceQuery.status === "error" ? (
        <FailureAlert
          title="Workspace options unavailable"
          error={workspaceQuery.error}
          fallback="Hub couldn't load this Orbit workspace's projects and members. You can still paste a project ID above."
          onRetry={workspaceQuery.refetch}
        />
      ) : null}
      {projectQuery.status === "error" ? (
        <FailureAlert
          title="Project statuses and labels unavailable"
          error={projectQuery.error}
          fallback="Hub couldn't load statuses and labels for this Orbit project."
          onRetry={projectQuery.refetch}
        />
      ) : null}
    </>
  );
}

function ManualMcpFields({
  value,
  onChange,
}: {
  value: TriggerFormValue;
  onChange: (value: TriggerFormValue) => void;
}) {
  const exposed = value.mcpExpose === true;
  return (
    <div className="grid gap-4">
      <CheckboxField
        id="trigger-mcp-expose"
        label="Expose as MCP tool"
        description="Advertise this manual trigger as a dedicated tool on /api/mcp so external MCP clients can dispatch it directly."
        checked={exposed}
        onChange={(checked) => {
          if (checked) {
            onChange({ ...value, mcpExpose: true });
            return;
          }
          const {
            mcpExpose: _expose,
            mcpDescription: _description,
            mcpToolName: _toolName,
            ...rest
          } = value;
          onChange(rest);
        }}
      />
      {exposed ? (
        <FormField
          id="trigger-mcp-description"
          name="mcpDescription"
          label="MCP tool description"
          description="Shown to external MCP clients in tools/list to explain when to call this trigger."
          kind="text"
          placeholder="Run a local DSH review on the repository"
          value={value.mcpDescription ?? ""}
          onChange={(next) => {
            const { mcpDescription: _previous, ...rest } = value;
            onChange(next === "" ? rest : { ...rest, mcpDescription: next });
          }}
        />
      ) : null}
    </div>
  );
}
